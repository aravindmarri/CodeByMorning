# Safety

An unattended coding agent runs code on your computer while you are not watching. This page states what CodeByMorning enforces itself, what it asks the assistant's host to enforce, and what remains your responsibility.

## Never automatic

A session does not:

- merge into any branch, or push anywhere;
- deploy, publish a package, or open a pull request;
- change billing settings or buy usage;
- touch your checked-out branch or working tree.

`cbm pr --create` pushes the session branch and opens a **draft** pull request, and only when you run it yourself.

## Enforced by the engine

These hold whatever the assistant does, because they happen in CodeByMorning's own code after the assistant has finished its turn:

- Work happens on a new branch in a separate worktree.
- Changes to protected paths, or outside allowed paths, are reverted before verification.
- Commits are made by the engine, after verification, never by the assistant.
- Only the engine sets a status to verified.
- Budgets for time, attempts and repeated failures stop the session.
- Variables that look like credentials are removed from the environment given to checks and to the assistant. `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are removed unless you opt in to API billing, so a key in your shell cannot silently change how a run is billed.
- Verification commands proposed by a plan are restricted to a narrow, safe shape.
- Text that looks like a credential is redacted from stored logs and reports.

## Requested from Claude Code

These rely on Claude Code honouring the options CodeByMorning passes:

- **Tool allow-list.** Planning and review get read-only tools. Implementation gets file editing, your project's check commands, and a few exact read-only git commands. No general shell access.
- **Deny-list.** `git push`, `git commit`, branch and history commands, `gh`, and package publishing are explicitly disallowed.
- **Guard hook.** A `PreToolUse` hook denies edits outside the worktree or to protected paths, and shell commands that push, publish, deploy, pipe downloads into an interpreter, delete recursively outside the worktree, or run destructive SQL. If the guard cannot read its rules it denies the call.
- **Permission mode.** Implementation runs with `acceptEdits`. CodeByMorning never passes `--dangerously-skip-permissions` or `bypassPermissions`.

If a future version of Claude Code changes how these options behave, the engine-side protections above still apply.

## Not protected

- **A worktree is not a sandbox.** It separates git state, not the file system, the network or your credentials. A process started in the worktree can read and write anything your user account can.
- **Running tests runs code.** The engine runs your project's test command on code written during the session. If the assistant writes a test that deletes files, the engine will run it. The command restrictions and the guard reduce the odds; they do not remove the risk.
- **The guard is pattern matching.** It blocks well-known dangerous commands. It is not a complete policy.
- **Prompt injection.** The assistant reads your repository. Text in a file can try to instruct it. The engine treats everything the assistant returns as untrusted and re-checks it, but it cannot stop the assistant from being misled about what to write.
- **Secrets on disk.** Credential variables are removed from the environment, but files in your home directory are not hidden.

## Recommendations

- For a repository you do not fully trust, or for long sessions, run CodeByMorning inside a container, a VM or a dev container with no access to production credentials.
- Keep `protectedPaths` strict and use `allowedPaths` to confine a session to the directories it should touch.
- Leave `provider.extraAllowedTools` empty unless you know exactly what an entry allows.
- Review the diff before merging. Always.

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md).
