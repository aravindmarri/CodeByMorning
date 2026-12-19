# Command reference

Run every command from the root of the repository. `cbm` below stands for `node "${CLAUDE_PLUGIN_ROOT}/bin/cbm.js"` when the CLI is not installed globally. `cbm --help` prints the authoritative list for the installed version.

## Try it

| Command | What it does |
| --- | --- |
| `cbm demo` | Runs a complete session on a bundled sample project in a new temporary folder. No AI, no network. The agent is simulated and labelled as such; the git operations, test runs and report are real. `--fast` skips the pauses, `--open` opens the HTML report, `--dir <folder>` chooses where the sample project is created. The folder is left in place and its path is printed, so you can look around and delete it afterwards. |
| `cbm doctor` | Checks git state, the detected stack, the checks it will run, whether the assistant CLI is installed and signed in (read from `claude auth status`, without showing account details), and other things that would stop a session from starting. A passing check cannot prove usage is left or that the run will finish; see [install](../../../docs/install.md#what-a-passing-check-does-not-prove). Changes nothing. `--json` for scripts. |

## Run

| Command | What it does |
| --- | --- |
| `cbm plan "<request>"` | Asks the assistant for a requirement ledger and prints it, with a session id to start later. It writes no code, but it does create the session branch and worktree, and runs your `setup` commands and the baseline checks there. |
| `cbm start "<request>"` | Plans, then implements and verifies each requirement in a new worktree on a new branch. |
| `cbm start --session <id>` | Starts a session that `plan` created. |
| `cbm status [id]` | Progress of the latest or given session, with its state: `planned`, `running`, `interrupted`, `paused`, `stopped` or `finished`. If the session branch was discarded, the branch line says so. `--json` for scripts; it includes `state` and `branchDeleted`. |
| `cbm stop [id]` | Asks the session to stop after the current step. Progress is kept. |
| `cbm resume [id]` | Continues a stopped, paused or interrupted session from its last checkpoint. It also reopens a finished session that still has blocked, deferred or pending requirements: blocked and deferred ones are set back to pending and tried again. Failed requirements are not reopened; use `cbm fix` for those. `--for 2h` or `--until 07:00` extends the time budget; `--detach` continues in the background. Refuses when the session branch was discarded. |

Options for `start`:

| Option | Meaning |
| --- | --- |
| `--until 07:00` | A deadline on the local clock: the next time it shows this time. New work stops `limits.reserveMinutes` (10 by default) before it. It does not raise the working-time limit below. |
| `--for 6h` | The working-time limit for this run. Without it the limit is `limits.maxDurationMinutes` (8 hours by default). New work stops `limits.reserveMinutes` before the limit. |
| `--focus` | Treat the request as a single requirement; no planning step. Without `--check` the requirement has no acceptance command and can be at most partially verified. |
| `--check "<command>"` | Acceptance command for `--focus`. Repeatable. |
| `--plan <file>` | Use a plan file instead of asking the assistant. |
| `--template <name>` | Wrap the request in a saved template (`cbm templates`). |
| `--allow <path>` | Only these paths may change. Repeatable. |
| `--protect <path>` | Never change these paths, in addition to the defaults. Repeatable. |
| `--max-attempts <n>` | Attempts per requirement, from 1 to 10. Default 3. |
| `--no-review` | Skip the independent review at the end. |
| `--detach` | Run in the background and return immediately. Cannot be combined with `--focus` or `--plan`. |

When both `--until` and a working-time limit apply, the session stops at whichever comes first. A session started at 21:00 with only `--until 07:00` therefore stops starting new work after 7 hours 50 minutes of work, not at 07:00; add `--for 10h` to cover the night.

An option a command does not know is an error: the command prints `Unknown option "--name".` and exits with code 1. A value that cannot be read (for example `--until 25:00`, `--for soon`, or a `--script` file that is missing or not valid) is reported as a one-line error with exit code 1, and no session is created.

`plan` accepts the same options as `start` except `--session` and `--detach`. Three more options exist that `cbm --help` does not list: `--model <name>` passes a model name to the assistant, `--provider <name>` selects the provider (only `claude-code` in this release), and `--script <file>` runs a simulated agent from a script (the script format is described in `docs/providers.md`).

## Review

| Command | What it does |
| --- | --- |
| `cbm report [id]` | The morning report. `--format md`, `json` or `pr` prints that format; `--format html` prints the path of the HTML file; `--open` opens the HTML report. `--share` writes `report.share.json` and prints its path: statuses, counts, finding rule ids, timings and versions, with no request text, requirement titles, file names, commit subjects, commands, evidence or local paths. Attach that file, not `report.json`, to a public issue (see `docs/sharing-reports.md`). |
| `cbm review [id] [R#]` | Requirements with their evidence. For a failed check the path of its log is shown. `--diff` shows the change for one requirement. |
| `cbm fix <R#> "<hint>"` | Retries one requirement of the latest session with the user's guidance, in the foreground. `--session <id>` picks another session. It gets one more hour of working time unless `--for` says otherwise. Refuses when the session branch was discarded. |
| `cbm pr [id]` | Prints a pull request description built from the evidence. `--create` pushes the session branch to `origin` and opens a draft pull request with `gh`; it never merges. `--create` refuses for a session that used a simulated agent (the demo or `--script`). `cbm pr` refuses when the session branch was discarded. |
| `cbm keep [id]` | Removes the worktree, keeps the branch. Running it again is harmless: it says the worktree was already removed and exits with code 0. |
| `cbm discard [id] --yes` | Removes the worktree and the branch. The session's report and evidence are kept. Running it again is harmless: it says the session was already discarded and exits with code 0. |
| `cbm history` | Past sessions in this repository, each with a mark, its state and how many requirements are verified. A finished session is marked `✓` when every requirement is verified, `✗` when none is verified or partially verified, and `!` otherwise (`+`, `x` and `!` on terminals without Unicode). A session whose branch was discarded is labelled `(discarded)`. `--json` for scripts; each entry includes `state`, `tone` and `discarded`. |

## Anywhere

| Command | What it does |
| --- | --- |
| `cbm audit --base main` | Checks the commits on the current branch against a base for weakened tests, lowered quality gates, possible secrets, protected-path changes and new dependencies. Uncommitted changes are not included. No AI. Useful on any branch, including ones written by hand. When the branch has no commits beyond the base, it says so and reports nothing to audit. A base that does not exist, or a shallow clone whose history does not reach the point where the branch started (fetch with `git fetch --unshallow`, or `fetch-depth: 0` in CI), is a one-line error with exit code 1. A branch larger than the session size limits is reported as a low finding to review in parts and does not block. A diff too long to read completely (over 32,000,000 characters) is never reported as clean: it gets a blocking `diff-incomplete` finding and exit code 1. `--json` for scripts; its `complete` field is `false` in that case. |
| `cbm config` | Shows the effective settings. `cbm config get <key>` prints one; `cbm config set <key> <value>` changes one. Settings live in `.codebymorning/config.json`. |
| `cbm templates` | Lists request templates. |

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success. For `start`, `resume` and `fix` this means the session ran to the end of its ledger, including when the verdict is NEEDS ATTENTION. |
| `1` | A command failed or was used wrongly, a session could not start, `doctor` found a blocker, or `audit` found a blocking problem. |
| `2` | For `start`, `resume` and `fix`: the session ended paused or stopped (time limit, usage limit, assistant unavailable, `cbm stop`, or an unexpected error) and has unfinished work. For `plan`: planning did not finish. |
