# Configuration

Settings live in `.codebymorning/config.json` in your repository. The file is optional; without it the defaults below apply. Unknown keys are rejected, so a typo is an error and not a silently ignored setting.

```bash
cbm config                                         # show the effective settings
cbm config get limits.maxAttemptsPerRequirement
cbm config set limits.maxAttemptsPerRequirement 2
```

When a session first runs, `.codebymorning/sessions/` and `.codebymorning/worktrees/` are added to `.git/info/exclude`, so session records and worktrees are not committed. `config.json` and `templates/` are not excluded: they show up as untracked files, and you can commit them to share settings with a team.

## Defaults

```json
{
  "limits": {
    "maxDurationMinutes": 480,
    "maxAttemptsPerRequirement": 3,
    "maxChangedFiles": 60,
    "maxChangedLines": 4000,
    "attemptTimeoutSec": 1800,
    "checkTimeoutSec": 900,
    "reserveMinutes": 10,
    "maxUsageWaitMinutes": 330
  },
  "allowedPaths": [],
  "protectedPaths": [
    ".env", ".env.*", "*.pem", "*.key", "*.pfx", "id_rsa", "id_ed25519", "secrets/**",
    ".git", ".git/**", ".gitattributes", ".husky/**",
    ".github/workflows/**", ".codebymorning/**", "**/.claude/**", ".mcp.json", "CLAUDE.md", "AGENTS.md",
    "**/node_modules/**", "**/.venv/**", "**/site-packages/**"
  ],
  "allowedCommands": [],
  "allowNewDependencies": false,
  "checks": [],
  "setup": [],
  "keepEnv": [],
  "worktreeDir": ".codebymorning/worktrees",
  "review": { "enabled": true },
  "provider": { "name": "claude-code", "allowApiBilling": false, "extraAllowedTools": [] },
  "report": {}
}
```

`protectedPaths` and `allowedCommands` work differently from the other lists: what you configure is added to the built-in entries, it does not replace them. See the table below.

## Settings

| Key | Meaning |
| --- | --- |
| `limits.maxDurationMinutes` | Working time for a session. `--for` replaces it for one run. `--until` does not: it adds a clock deadline, and the session stops at whichever comes first. With the default of 480, a session started more than 8 hours before its `--until` time stops early unless you also pass `--for`. |
| `limits.maxAttemptsPerRequirement` | Attempts before a requirement is marked failed. |
| `limits.maxChangedFiles`, `limits.maxChangedLines` | Size of the whole session's change, counted from the commit the session started from. An attempt that takes the session over either limit is rejected and its requirement is marked failed. Split the work into smaller sessions. |
| `limits.attemptTimeoutSec` | Longest one assistant invocation may run. |
| `limits.checkTimeoutSec` | Longest one check may run. A check that times out counts as failed. |
| `limits.reserveMinutes` | Time kept back before the deadline or the working-time limit for final verification and the report. No new attempt starts inside it. |
| `limits.maxUsageWaitMinutes` | Longest the engine waits, during implementation, for a usage limit to reset before pausing instead. It waits only when the assistant gave a reset time it can read with certainty, and at most three times in a row for one requirement. |
| `allowedPaths` | If not empty, only these paths may change. Glob patterns, matched without regard to letter case on Windows and macOS. |
| `protectedPaths` | Never changed. A change to one is reverted and reported. Glob patterns, matched without regard to letter case on Windows and macOS. Your entries are added to the built-in list shown above; the built-in entries cannot be removed, so for example `.github/workflows/**` is always protected. The built-in list covers credential files, git's own files, CI workflows, this tool's state, files that configure or instruct an AI assistant (`.claude/`, `.mcp.json`, `CLAUDE.md`, `AGENTS.md`) and installed dependencies. |
| `allowedCommands` | Command prefixes a plan may use for verification, and that the assistant may run. `npm run`, `pnpm run`, `yarn run`, `mvn` and Gradle are held to extra rules; see [safety.md](safety.md#verification-commands-from-a-plan). When a session starts, the commands of the project's checks and the usual commands for the detected stack (for example `npm test`, `dotnet test`) are added to whatever you list here, so your entries extend that set and do not replace it. `cbm config get allowedCommands` shows only your own entries, which is `[]` by default. |
| `allowNewDependencies` | When false, a new dependency is flagged in the report for your review. |
| `checks` | The project-wide checks: `{ "id", "name", "kind", "command", "timeoutSec" }`. Only `command` is required. `kind` is `build`, `typecheck`, `lint`, `test` or `custom`, and defaults to `custom`; `id` defaults to `check-1`, `check-2`, ... and `name` to the command. Test counts are read from the output of `test` and `custom` checks only. Empty means "detect from the stack". Run `cbm doctor` to see what was detected. |
| `setup` | Commands run once in the new worktree before the baseline, for example `["npm ci"]`. |
| `keepEnv` | Environment variable names that look like credentials but should still reach checks and the assistant. By default such variables are removed. |
| `worktreeDir` | Where session worktrees are created, relative to the repository root. |
| `review.enabled` | Whether a separate review pass runs at the end. |
| `provider.name` | `claude-code`. |
| `provider.model` | Passed to the assistant as its model, if set. |
| `provider.allowApiBilling` | When false, API-key variables are removed so the subscription sign-in is used. |
| `provider.extraAllowedTools` | Additional tools the assistant may use, in Claude Code's permission syntax. Every entry widens what an unattended agent can do; add with care. |
| `report.greetingName` | Name used in the report greeting. Defaults to the first word of your git `user.name`. |

## Checks and verification commands

`checks` are trusted as written: you configured them. Commands that come from a plan are not: they must start with one of the session's allowed commands (see `allowedCommands` above), may not chain, redirect or expand variables, may use only a short list of options that select or report on tests, may not pass an argument starting with `@`, and may not point outside the project. Package scripts and `mvn` or Gradle goals are limited further, as [safety.md](safety.md#verification-commands-from-a-plan) describes. Adding a prefix to `allowedCommands` does not lift those other restrictions; a command you trust as written belongs in `checks`. A command that does not qualify becomes a manual step and the report says so. See [verification.md](verification.md).

## Request templates

A template is a Markdown file that wraps a request. Bundled templates are listed by `cbm templates`. Add your own in `.codebymorning/templates/<name>.md`; `{{request}}` is replaced with what you type:

```bash
cbm start "the billing module" --template add-tests --for 2h
```

## Dependencies in the worktree

A new worktree has no `node_modules`, `bin/` or virtual environment of its own. With the default `worktreeDir` it sits inside your repository, so Node resolves packages from your main checkout. For anything else, add a `setup` command (`npm ci`, `dotnet restore`, `pip install -e .`).

If your own test runner scans the whole repository, it may pick up files inside `.codebymorning/worktrees/` while a session exists. Exclude `.codebymorning/` in the runner's configuration, or set `worktreeDir` to a folder outside the repository such as `../cbm-worktrees` and add a `setup` command.
