# Troubleshooting

Start with `cbm doctor`. It checks most of what goes wrong before a session starts, including whether Claude Code says it is signed in. It cannot check that your plan has usage left, that the network will stay up, that the model you chose is available to you, or that the session will finish; see [install.md](install.md#what-a-passing-check-does-not-prove).

## Installing

**`npm install -g codebymorning` fails or installs something else.** CodeByMorning is not on the npm registry. Use `npm install -g github:aravindmarri/CodeByMorning`.

**`cbm: command not found` after installing.** npm's global bin folder is not on your PATH. Run `npm prefix -g` to find it, or use `npx github:aravindmarri/CodeByMorning <command>`.

**"Unsupported engine".** Node 22 or later is required. Check with `node --version`.

## Starting a session

**Doctor or `cbm start` says "Claude Code is installed but not signed in".** `claude auth status` reported that it is signed out, so no session was started. Run `claude auth login` (it uses your Claude subscription by default), then run `cbm doctor` or the `cbm start` command again.

**Doctor warns that the sign-in "was not checked".** Your Claude Code has no `claude auth status` command (an older version), its answer could not be read, or it did not answer within 20 seconds. A session still starts. Run `claude` once and check that it answers without asking you to sign in, or update Claude Code.

**Doctor warns that the sign-in expired or expires during the session.** Claude Code reports an expiry time for its stored sign-in, and it has passed or falls inside the session's working-time limit. Claude Code usually renews it by itself. To be safe before a long session, run `claude auth login`.

**Doctor warns about an API key or another provider.** Claude Code is signed in with an API key, or set to use a provider such as Amazon Bedrock or Google Vertex AI, so its use is billed there rather than to a Claude subscription. CodeByMorning runs Claude Code as it is configured and does not change this.

**A session paused with "Claude Code is not signed in".** The sign-in was lost or expired during the session. Run `claude auth login`, then `cbm resume`. The session is paused, not lost.

**Not a git repository, or no commits yet.** A session needs a commit to branch from.

**Doctor warns about uncommitted changes.** That is allowed: a session branches from your last commit and does not see or touch uncommitted work. Commit first if the session should build on it.

**No checks were detected.** CodeByMorning could not find a test command. Add one to `checks` in `.codebymorning/config.json`; see [configuration.md](configuration.md). Without a check, nothing can be verified.

**The baseline fails because dependencies are missing in the worktree.** Add a `setup` command such as `npm ci` or `dotnet restore`.

## During a session

**Nothing seems to happen.** `cbm status` shows the current step. A single attempt can take many minutes. For a detached session the engine log is `.codebymorning/sessions/<id>/engine.log`.

**The session paused with a usage limit.** During implementation the engine waits by itself when the assistant gives a reset time that it can read with certainty and that is within the time budget and `limits.maxUsageWaitMinutes`. In the other cases (no reset time, a reset time with a zone abbreviation such as `PST` or with a date, a third wait in a row for the same requirement that did not help, a limit during planning, a rate-limit or overload error) it pauses.

**"The session guard did not work when tested".** Before it starts an assistant, CodeByMorning runs its guard hook once and requires it to deny a `git push`. If that fails, no assistant is started and the session pauses. Check that Node.js and CodeByMorning are installed where a shell can run them, then run `cbm resume`.

**"The path ... contains characters that cannot be passed safely to the session guard".** The guard command is passed to a shell, so the paths of the project, Node.js and CodeByMorning may contain only letters, digits, spaces and `. _ - / : ~ + @ , ( ) =`. Move the project to such a path and start again.

**"Unknown option".** A command was given an option it does not have. `cbm --help` lists the options. Run `cbm resume` after the reset, with `--for 2h` if the budget is used up.

**The session stopped hours before the `--until` time.** A session works for at most `limits.maxDurationMinutes` (8 hours by default) whatever `--until` says. Run `cbm resume --for 3h`, and next time pass `--for` as well.

**A requirement is only "partially verified" although every check passed.** It has no acceptance command of its own, or it has a manual step. Give `--focus` runs a `--check`, or put a `command` in the plan's `verification`.

**A requirement failed with "files changed; the limit for this session is ...".** The session's total change went over `limits.maxChangedFiles` or `limits.maxChangedLines`. Split the request, or raise the limit.

**A requirement failed because the same verification failure repeated.** The assistant was stuck. Look at the evidence with `cbm review R#`, then give it a hint: `cbm fix R# "what to do differently"`.

**A verification command "will not be run".** A plan proposed a command outside the allowed shape. If the reason given is that it does not start with an authorised command, add its prefix to `allowedCommands`. For any other reason (shell operators, an option that is not on the short list, a path outside the project) a prefix does not help: put the command in `checks`, or add the exact, complete command to `allowedCommands`.

**The computer went to sleep.** The session stopped where it was. `cbm resume` continues from the last checkpoint.

## Afterwards

**My own tests now pick up files in `.codebymorning/worktrees/`.** Exclude `.codebymorning/` in your test runner, remove finished worktrees with `cbm keep` or `cbm discard --yes`, or move `worktreeDir` outside the repository.

**Path too long errors on Windows.** Set `worktreeDir` to a short path, for example `C:/cbm-wt`.

**I want to get rid of everything.** `cbm discard <id> --yes` removes a session's worktree and branch. Deleting `.codebymorning/` removes all session records; run `git worktree prune` afterwards.

## Reporting a bug

Open an issue with the output of `cbm doctor`, the command you ran, and the file written by `cbm report --share` if there was a session. That file leaves out your request, file names, commands, logs and paths; read it before attaching it, and do not attach `report.json`, evidence logs or diffs from a private repository. See [sharing reports](sharing-reports.md).
