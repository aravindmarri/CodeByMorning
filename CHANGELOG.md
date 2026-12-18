# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/). Before 1.0, minor versions may change behaviour.

## [0.1.0] - 2026-12-18

First preview release.

### Added

- `cbm` command-line tool: `demo`, `doctor`, `plan`, `start`, `status`, `stop`, `resume`, `report`, `review`, `fix`, `pr`, `keep`, `discard`, `history`, `config`, `audit`, `templates`.
- Requirement ledger with the statuses pending, in progress, verified, partially verified, implemented (not verified), blocked, failed and deferred, each change recorded with a reason.
- Engine that works on one requirement at a time in an isolated git worktree, with limits on time, attempts and change size, detection of repeated failures, and a checkpoint commit per verified requirement.
- Verification run by the engine: a baseline before any change, comparison of new against pre-existing failures, and a scan for weakened tests, lowered quality gates and suppressed checks. High and critical findings reject an attempt; medium findings (removed assertions, new suppressions) are reported.
- Scope protection: protected and allowed paths, with out-of-scope changes reverted, new git-ignored files removed and unplanned changes reported. The default protected paths cover credential files, git's own files, CI workflows, assistant configuration files and installed dependencies.
- Recovery from interruption, usage limits, damaged state files and unexpected changes in the worktree.
- Independent review pass with one corrective round.
- Morning report as terminal output, Markdown, self-contained HTML, JSON and a pull request description.
- Claude Code provider using the headless mode, with a tool allow-list, a deny-list and a guard hook. Experimental.
- Simulated agent for the demo, examples and tests.
- Claude Code plugin with the `/codebymorning` skill.
- `cbm audit` to scan any branch for weakened tests without AI.
- A .NET example with real `dotnet build` and `dotnet test` runs.

### Known limitations

- A complete unattended run with Claude Code has not been recorded yet; the provider is marked experimental. All failure-handling scenarios were tested with the simulated agent.
- `cbm doctor` checks that Claude Code is installed, not that it is signed in.
- The protections around the assistant are guard rails, not a sandbox. [docs/safety.md](docs/safety.md) lists what is not enforced.
- The test suite has passed on Windows 11 with Node 24. Linux, macOS and Node 22 and 26 are run in CI, and no CI run is recorded yet.
- Stack detection and the Mocha and Maven output parsers have no tests. Output from Swift, Gradle and Python `unittest` is not parsed; those projects are judged by exit codes.
- The report shows the net number of new tests, not their names, and the cost figure is in `report.json` only.
- `--until` does not extend the default 8-hour working limit; pass `--for` as well for longer sessions.
- Requirements are worked on one at a time.
- Not published to the npm registry; install from GitHub.
- End-to-end runs exist for JavaScript and .NET only.

[0.1.0]: https://github.com/aravindmarri/CodeByMorning/releases/tag/v0.1.0
