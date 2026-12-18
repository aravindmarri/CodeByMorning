# Safety

An unattended coding agent runs code on your computer while you are not watching. This page states what CodeByMorning enforces itself, what it asks the assistant's host to enforce, and what is not enforced at all.

## Never done by the engine

CodeByMorning's own code does not:

- merge into any branch, or push anywhere;
- deploy, publish a package, or open a pull request;
- change billing settings or buy usage;
- change your checked-out branch, your commits or your uncommitted files.

The assistant is a separate program. It is denied the commands that would push, publish or deploy by the measures described below, and those measures are guard rails, not a sandbox. Read [What is not enforced](#what-is-not-enforced) before you rely on them.

The engine does write to your repository folder in two places: its own records and, by default, the worktree go under `.codebymorning/`, and two lines are added to `.git/info/exclude`. `cbm plan` does this too.

`cbm pr --create` pushes the session branch and opens a **draft** pull request, and only when you run it yourself. It refuses for a session that used a simulated agent.

## Enforced by the engine

These happen in CodeByMorning's own code, after the assistant has finished its turn:

- Work happens on a new branch in a separate worktree.
- Changes to protected paths, or outside allowed paths, are reverted before verification. When a file is renamed into or out of such a path, both halves of the rename are reported and reverted. Path patterns are matched without regard to letter case on Windows and macOS.
- A git-ignored file that appears during an attempt is removed before verification, because no diff would show it. New entries in common dependency and build-output directories (`node_modules`, `dist`, `build`, `bin`, `obj`, `target`, `coverage`, `__pycache__` and similar) are left alone.
- Commits are made by the engine, after verification. If the assistant commits, switches branch or detaches HEAD anyway, the engine puts HEAD back on the session branch at the last checkpoint, keeps the files for verification and records an `agent-moved-head` finding.
- The engine's own git commands run with `core.fsmonitor` off and `core.hooksPath` pointed at the null device, so repository configuration cannot start another program from them, and with credential-looking variables removed from their environment. Checkpoint commits also skip hooks and signing.
- Before each of those git commands, the worktree's `.git` file is checked: it must be a regular file that names a git directory outside the worktree. If it is not, the command is refused and the session pauses with a critical `worktree-git-file-changed` finding.
- Only the engine sets a status to verified.
- Budgets for time, attempts and repeated failures stop the session.
- Variables that look like credentials are removed from the environment given to checks and to the assistant. That covers names containing words such as `TOKEN`, `SECRET`, `PASSWORD`, `PASSPHRASE`, `API_KEY`, `AUTH` or `DSN`, database URLs and connection strings, webhook variables, and variables that grant access without holding a secret (`SSH_AUTH_SOCK`, `KUBECONFIG`, `GOOGLE_APPLICATION_CREDENTIALS`, `AWS_SHARED_CREDENTIALS_FILE`, `DOCKER_CONFIG`, `GIT_ASKPASS` and a few more). List a name in `keepEnv` to let it through. `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are removed unless you opt in to API billing, so a key in your shell cannot silently change how a run is billed. One exception: variables whose names start with `CLAUDE_CODE_OAUTH_` are passed to the assistant (not to checks), because they carry the Claude Code sign-in the run is meant to use.
- Verification commands proposed by a plan are restricted to a narrow shape (see below).
- Text that looks like a credential is redacted from stored logs, saved patches and reports. That covers known token formats, whole private-key blocks, passwords inside URLs, bearer tokens, `KEY=value` style assignments whose value contains a digit, and the literal values (8 characters or longer) of the credential-named variables in CodeByMorning's own environment.
- Redaction does not remove names, email addresses, host names or source code. Before posting anything from a session publicly, use `cbm report --share`; see [sharing-reports.md](sharing-reports.md).
- Text written by the assistant (plan text, summaries, blockers, review reasons) is flattened to one line with control characters and terminal escape sequences removed. In the Markdown report and the pull request description, text from the assistant, from test runners and from file names is escaped so it cannot add formatting, links, images, HTML or mentions.

### Verification commands from a plan

A plan may come from an assistant that read your repository, so a command it proposes is run only when all of these hold:

- It starts with one of the session's allowed commands, uses plain characters only (no shell operators, expansion, redirection, line breaks or control characters), and names no path outside the project.
- Its options come from a short list that selects or reports on tests (such as `--filter`, `-t`, `-k`, `-run`, `--nologo`).
- No argument starts with `@`, which build tools read as a file of further options.
- For `npm run`, `pnpm run` and `yarn run`, the script is either one of the session's own checks or is named like a test, lint, type-check, build, format or coverage script, and its name contains none of the words in the next point.
- For `mvn` and Gradle, every goal or task is one of `test`, `verify`, `check`, `build`, `compile`, `clean`, `assemble`, `classes`, `testClasses`, `test-compile` or `integration-test`.
- No bare argument (one that is not the value of a test-selection option) contains a word that suggests an effect outside the worktree (`deploy`, `publish`, `release`, `push`, `migrat`, `reset`, `destroy`, `upload`, `rollback`), unless the argument is a path with a `test`, `spec` or `e2e` part.

Anything else becomes a manual step and the report says so.

## Requested from Claude Code

These rely on Claude Code honouring the options CodeByMorning passes:

- **Tool allow-list.** Planning and review get `Read`, `Glob` and `Grep` only. Editing tools, `Bash`, `PowerShell`, `WebFetch` and `WebSearch` are disallowed for them, and they run with `--permission-mode dontAsk` when the installed Claude Code lists that mode. Implementation gets file editing, a few exact read-only git commands, and the session's allowed commands as Bash permissions: each command in its exact form, and with further arguments only when it is a test runner. `mvn` and Gradle commands are granted in their exact form only, and a bare `npm run`, `pnpm run` or `yarn run` is not granted at all. No general shell access.
- **Deny-list.** `git push`, `git commit`, branch and history commands, `gh`, and package publishing are explicitly disallowed.
- **Guard hook.** A `PreToolUse` hook, started with the same Node.js binary that runs CodeByMorning, checks every edit and shell command of the assistant:
  - It denies edits outside the worktree or to protected paths. Symbolic links are resolved before the path is judged. On Windows, trailing dots and spaces in a name are ignored the way the file system ignores them, and a path with an alternate data stream (`name:stream`) is denied.
  - It denies git commands that change history, branches, remotes or configuration (`push`, `commit`, `checkout`, `switch`, `restore`, `reset`, `merge`, `rebase`, `cherry-pick`, `revert`, `worktree`, `clean`, `stash`, `tag`, `remote`, `config`, `update-ref`, `symbolic-ref`, `filter-branch`, and `git branch` with a force, delete, move or copy option), including when `-C`, `--git-dir`, `--work-tree`, `--namespace` or `--exec-path` comes before the subcommand.
  - It denies `gh`, package publishing, a list of deployment commands, piping a download into an interpreter, recursive deletion outside the worktree, destructive SQL statements and `sudo`.
  - Every failure of the guard denies the call: if it cannot read its input or its rules it exits with code 2, which Claude Code treats as a block.
- **Guard self-test.** Before the first assistant invocation of a run, the engine runs the guard command itself and requires it to deny a `git push` and to allow a test command. If that fails, no assistant is started and the session pauses.
- **Permission mode.** Implementation runs with `acceptEdits`. CodeByMorning never passes `--dangerously-skip-permissions` or `bypassPermissions`.

If a future version of Claude Code changes how these options behave, the engine-side protections above still apply.

## What is not enforced

- **Claude Code still loads the repository's own settings.** Project settings, `CLAUDE.md` and MCP configuration that are already in the repository are read by Claude Code as usual. The planning and review roles are read-only, but they can read any file your user account can, not only files in the repository.
- **Changes in ignored directories are not detected.** A change inside a directory that git already ignored before the attempt, and new files in build-output directories, are not seen when they are made by a command the assistant runs. Only a direct `Edit` or `Write` to a protected path there is denied.
- **This is not a sandbox.** The allowed test and build commands execute your project's code, including code written during the session, with your user account's access to the file system and the network. A worktree separates git state and nothing else.
- **The risky-word filter is a name heuristic.** It looks at what a script, goal or argument is called, not at what it does. A script named `test` that deploys is run.
- **The `.git` file check is not continuous.** It happens before each git command the engine runs, not while the assistant or a check is running.
- **Redaction is best effort.** Short values are not matched, HTTP Basic credentials are not recognised, and a secret in a shape the patterns do not know is stored as written.
- **Some repository paths are refused.** The guard command is passed to a shell, so the paths of the session folder, Node.js and CodeByMorning may contain only letters, digits, spaces and `. _ - / : ~ + @ , ( ) =`. A path containing `$`, `;`, `&`, `'`, `"`, `%`, `!` or a backtick is refused and no assistant is started.
- **The guard self-test has a limit.** It proves that the hook works when started from CodeByMorning's shell. It does not prove that Claude Code invokes the hook.

Two more things follow from the above. The guard and the deny-list are pattern matching: they block well-known dangerous commands and are not a complete policy. And the assistant reads your repository, so text in a file can try to instruct it. The engine treats everything the assistant returns as untrusted and re-checks it, but it cannot stop the assistant from being misled about what to write.

## Recommendations

- For a repository you do not fully trust, or for long sessions, run CodeByMorning inside a container, a VM or a dev container with no access to production credentials.
- Keep `protectedPaths` strict and use `allowedPaths` to confine a session to the directories it should touch.
- Leave `provider.extraAllowedTools` empty unless you know exactly what an entry allows.
- Review the diff before merging. Always.

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md).
