# Troubleshooting

Start with `cbm doctor`. It checks most of what goes wrong.

## Installing

**`npm install -g codebymorning` fails or installs something else.** CodeByMorning is not on the npm registry. Use `npm install -g github:aravindmarri/CodeByMorning`.

**`cbm: command not found` after installing.** npm's global bin folder is not on your PATH. Run `npm prefix -g` to find it, or use `npx github:aravindmarri/CodeByMorning <command>`.

**"Unsupported engine".** Node 22 or later is required. Check with `node --version`.

## Starting a session

**"Claude Code is not signed in".** Run `claude`, then `/login`, then `cbm resume`. The session is paused, not lost.

**Not a git repository, or no commits yet.** A session needs a commit to branch from.

**Doctor warns about uncommitted changes.** That is allowed: a session branches from your last commit and does not see or touch uncommitted work. Commit first if the session should build on it.

**No checks were detected.** CodeByMorning could not find a test command. Add one to `checks` in `.codebymorning/config.json`; see [configuration.md](configuration.md). Without a check, nothing can be verified.

**The baseline fails because dependencies are missing in the worktree.** Add a `setup` command such as `npm ci` or `dotnet restore`.

## During a session

**Nothing seems to happen.** `cbm status` shows the current step. A single attempt can take many minutes. For a detached session the engine log is `.codebymorning/sessions/<id>/engine.log`.

**The session paused with a usage limit.** If the reset is within the time budget the engine waits by itself. Otherwise run `cbm resume` after the reset, with `--for 2h` if the budget is used up.

**A requirement failed because the same verification failure repeated.** The assistant was stuck. Look at the evidence with `cbm review R#`, then give it a hint: `cbm fix R# "what to do differently"`.

**A verification command "will not be run".** A plan proposed a command outside the allowed shape. Add the command's prefix to `allowedCommands` if you trust it, or put it in `checks`.

**The computer went to sleep.** The session stopped where it was. `cbm resume` continues from the last checkpoint.

## Afterwards

**My own tests now pick up files in `.codebymorning/worktrees/`.** Exclude `.codebymorning/` in your test runner, remove finished worktrees with `cbm keep` or `cbm discard --yes`, or move `worktreeDir` outside the repository.

**Path too long errors on Windows.** Set `worktreeDir` to a short path, for example `C:/cbm-wt`.

**I want to get rid of everything.** `cbm discard <id> --yes` removes a session's worktree and branch. Deleting `.codebymorning/` removes all session records; run `git worktree prune` afterwards.

## Reporting a bug

Open an issue with the output of `cbm doctor`, the command you ran, and the session's `report/report.json` if there is one. Reports are redacted for common credential formats, but read the file before attaching it.
