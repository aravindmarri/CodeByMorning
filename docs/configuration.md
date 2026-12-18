# Configuration

Settings live in `.codebymorning/config.json` in your repository. The file is optional; without it the defaults below apply. Unknown keys are rejected, so a typo is an error and not a silently ignored setting.

```bash
cbm config                                         # show the effective settings
cbm config get limits.maxAttemptsPerRequirement
cbm config set limits.maxAttemptsPerRequirement 2
```

`.codebymorning/` is added to `.git/info/exclude`, so it is not committed. To share settings with a team, commit a copy elsewhere and have each developer place it.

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
  "protectedPaths": [".env", ".env.*", "*.pem", "*.key", "*.pfx", "id_rsa", "id_ed25519", ".git/**", ".github/workflows/**", ".codebymorning/**", "secrets/**"],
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

## Settings

| Key | Meaning |
| --- | --- |
| `limits.maxDurationMinutes` | Working time for a session. `--for` and `--until` override it per run. |
| `limits.maxAttemptsPerRequirement` | Attempts before a requirement is marked failed. |
| `limits.maxChangedFiles`, `limits.maxChangedLines` | Size of the whole session's change. Going over is reported; it is a signal to split the work. |
| `limits.attemptTimeoutSec` | Longest one assistant invocation may run. |
| `limits.checkTimeoutSec` | Longest one check may run. A check that times out counts as failed. |
| `limits.reserveMinutes` | Time kept back before the deadline for final verification and the report. |
| `limits.maxUsageWaitMinutes` | Longest the engine waits for a usage limit to reset before pausing instead. |
| `allowedPaths` | If not empty, only these paths may change. Glob patterns. |
| `protectedPaths` | Never changed. A change to one is reverted and reported. |
| `allowedCommands` | Command prefixes a plan may use for verification, and that the assistant may run. Empty means "detect from the stack" (for example `npm test`, `dotnet test`). |
| `allowNewDependencies` | When false, a new dependency is flagged in the report for your review. |
| `checks` | The project-wide checks: `{ "id", "name", "kind", "command", "timeoutSec" }`, where `kind` is `build`, `typecheck`, `lint` or `test`. Empty means "detect from the stack". Run `cbm doctor` to see what was detected. |
| `setup` | Commands run once in the new worktree before the baseline, for example `["npm ci"]`. |
| `keepEnv` | Environment variable names that look like credentials but should still reach checks and the assistant. By default such variables are removed. |
| `worktreeDir` | Where session worktrees are created, relative to the repository root. |
| `review.enabled` | Whether a separate review pass runs at the end. |
| `provider.name` | `claude-code`. |
| `provider.model` | Passed to the assistant as its model, if set. |
| `provider.allowApiBilling` | When false, API-key variables are removed so the subscription sign-in is used. |
| `provider.extraAllowedTools` | Additional tools the assistant may use, in Claude Code's permission syntax. Every entry widens what an unattended agent can do; add with care. |
| `report.greetingName` | Name used in the report greeting. Defaults to your git user name. |

## Checks and verification commands

`checks` are trusted as written: you configured them. Commands that come from a plan are not: they must start with an entry in `allowedCommands` and may not chain, redirect, expand variables, load other code or point outside the project. A command that does not qualify becomes a manual step and the report says so. See [verification.md](verification.md).

## Request templates

A template is a Markdown file that wraps a request. Bundled templates are listed by `cbm templates`. Add your own in `.codebymorning/templates/<name>.md`; `{{request}}` is replaced with what you type:

```bash
cbm start "the billing module" --template add-tests --for 2h
```

## Dependencies in the worktree

A new worktree has no `node_modules`, `bin/` or virtual environment of its own. With the default `worktreeDir` it sits inside your repository, so Node resolves packages from your main checkout. For anything else, add a `setup` command (`npm ci`, `dotnet restore`, `pip install -e .`).

If your own test runner scans the whole repository, it may pick up files inside `.codebymorning/worktrees/` while a session exists. Exclude `.codebymorning/` in the runner's configuration, or set `worktreeDir` to a folder outside the repository such as `../cbm-worktrees` and add a `setup` command.
