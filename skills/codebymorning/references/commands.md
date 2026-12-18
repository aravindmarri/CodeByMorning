# Command reference

Run every command from the root of the repository. `cbm` below stands for `node "${CLAUDE_PLUGIN_ROOT}/bin/cbm.js"` when the CLI is not installed globally. `cbm --help` prints the authoritative list for the installed version.

## Try it

| Command | What it does |
| --- | --- |
| `cbm demo` | Runs a complete session on a bundled sample project in a temporary folder. No AI, no network. The agent is simulated and labelled as such; the git operations, test runs and report are real. `--fast` skips the pauses, `--open` opens the HTML report, `--dir <folder>` chooses where the sample project is created. |
| `cbm doctor` | Checks git state, the detected stack, the checks it will run, the assistant CLI and its login, and anything that would stop an unattended session. Changes nothing. |

## Run

| Command | What it does |
| --- | --- |
| `cbm plan "<request>"` | Asks the assistant for a requirement ledger and prints it. No code changes. Prints a session id to start later. |
| `cbm start "<request>"` | Plans, then implements and verifies each requirement in a new worktree on a new branch. |
| `cbm start --session <id>` | Starts a session that `plan` created. |
| `cbm status [id]` | Progress of the latest or given session. `--json` for scripts. |
| `cbm stop [id]` | Asks the session to stop after the current step. Progress is kept. |
| `cbm resume [id]` | Continues a stopped, paused or interrupted session from its last checkpoint. `--for 2h` or `--until 07:00` extends the time budget. |

Options for `start`:

| Option | Meaning |
| --- | --- |
| `--until 07:00` | Stop starting new work at this local time. |
| `--for 6h` | Or after this much working time. |
| `--focus` | Treat the request as a single requirement; no planning step. |
| `--check "<command>"` | Acceptance command for `--focus`. Repeatable. |
| `--plan <file>` | Use a plan file instead of asking the assistant. |
| `--template <name>` | Wrap the request in a saved template (`cbm templates`). |
| `--allow <path>` | Only these paths may change. Repeatable. |
| `--protect <path>` | Never change these paths, in addition to the defaults. Repeatable. |
| `--max-attempts <n>` | Attempts per requirement. Default 3. |
| `--no-review` | Skip the independent review at the end. |
| `--detach` | Run in the background and return immediately. |

## Review

| Command | What it does |
| --- | --- |
| `cbm report [id]` | The morning report. `--format md`, `html`, `json` or `pr`; `--open` opens the HTML report. |
| `cbm review [id] [R#]` | Requirements with their evidence. `--diff` shows the change for one requirement. |
| `cbm fix <R#> "<hint>"` | Retries one requirement with the user's guidance. |
| `cbm pr [id]` | Prints a pull request description built from the evidence. `--create` pushes the session branch to `origin` and opens a draft pull request with `gh`; it never merges. |
| `cbm keep [id]` | Removes the worktree, keeps the branch. |
| `cbm discard [id] --yes` | Removes the worktree and the branch. |
| `cbm history` | Past sessions in this repository. |

## Anywhere

| Command | What it does |
| --- | --- |
| `cbm audit --base main` | Checks the current branch against a base for weakened tests, lowered quality gates and possible secrets. No AI. Useful on any branch, including ones written by hand. |
| `cbm config` | Shows settings. `cbm config set <key> <value>` changes one. Settings live in `.codebymorning/config.json`. |
| `cbm templates` | Lists request templates. |

## Exit codes

`0` success, including a finished session that needs attention. `1` a command failed, a session could not run, or `audit` found a blocking problem.
