# Compatibility

Statuses: **Verified** means exercised by automated tests or an end-to-end run whose result is recorded in [evaluations/](../evaluations/README.md). **Passed in CI** means a recorded GitHub Actions run passed there; the date and run are given. **Experimental** means implemented and at most partly tested, and not run end to end. **Not tested** means implemented with no test. **Planned** means not implemented. **Unsupported** means it will not work.

Last updated for 0.1.0.

## Operating systems and runtimes

| Environment | Status | Notes |
| --- | --- | --- |
| Windows 11, Node 24 | Verified | The suite passes on the development machine. |
| Windows (GitHub Actions), Node 22, 24 and 26 | Passed in CI | [CI run 50383315140](https://github.com/aravindmarri/CodeByMorning/actions/runs/50383315140), 2026-12-18, commit `f3b6f22`. |
| Ubuntu (GitHub Actions), Node 22, 24 and 26 | Passed in CI | [CI run 50383315140](https://github.com/aravindmarri/CodeByMorning/actions/runs/50383315140), 2026-12-18, commit `f3b6f22`. That commit skipped one Windows-only wrapper test outside Windows; the replacement that runs it everywhere has passed locally on Windows and awaits its own CI run. |
| macOS (GitHub Actions), Node 22, 24 and 26 | Passed in CI | [CI run 50383315140](https://github.com/aravindmarri/CodeByMorning/actions/runs/50383315140), 2026-12-18, commit `f3b6f22`. That commit skipped one Windows-only wrapper test outside Windows; the replacement that runs it everywhere has passed locally on Windows and awaits its own CI run. |
| Node 20 and earlier | Unsupported | Uses APIs from Node 22 |
| git 2.30 or later | Verified with 2.45 | Needs worktree support |

On Windows, very deep project paths can exceed the 260-character limit once a worktree is nested inside them. Set `worktreeDir` to a short path if builds fail with path-length errors.

## Project types

| Stack | Detection | Test-output parsing | End-to-end |
| --- | --- | --- | --- |
| JavaScript / TypeScript (node:test) | Verified (demo, scenario suite) | Verified (unit test) | Verified (demo, scenario suite) |
| JavaScript / TypeScript (Jest, Vitest) | Verified (same detection as above) | Verified (unit test) | Experimental |
| JavaScript / TypeScript (Mocha) | Verified (same detection as above) | Not tested | Experimental |
| .NET (xUnit; `dotnet build`, `dotnet test`) | Verified ([example](../examples/dotnet-inventory)) | Verified (unit test, example) | Verified ([example](../examples/dotnet-inventory), net10.0, scripted assistant) |
| Python (pytest) | Not tested | Verified (unit test) | Experimental |
| Python (unittest) | Not tested | Not parsed; exit codes only | Experimental |
| Go, Rust | Not tested | Verified (unit test) | Experimental |
| Java (Maven) | Not tested | Not tested | Experimental |
| Java (Gradle), Swift | Not tested | Not parsed; exit codes only | Experimental |
| Anything else | Configure `checks` yourself | Exit codes only | Experimental |

There is no unit test for stack detection. It is exercised only where a whole session runs: JavaScript in the demo and scenario suite, .NET in the example.

When test output is not recognised, verification still works on exit codes. What is lost is the per-test comparison with the baseline.

## AI assistants

| Assistant | Status | Notes |
| --- | --- | --- |
| Claude Code (headless `claude -p`) | Experimental | Developed against 2.1.x. How a finished `claude -p` call is classified (not signed in, usage limit, timeout, malformed output) is unit-tested. A complete unattended run has not been recorded for 0.1.0. |
| Simulated agent (`--script`) | Verified | For the demo, examples and tests. Always labelled in reports. All failure-handling scenarios were run with this agent, not with a real model. |
| Codex CLI, Gemini CLI, Aider, OpenHands, others | Planned | See [providers.md](providers.md). |

## Integrations

| Integration | Status | Notes |
| --- | --- | --- |
| Claude Code plugin and `/codebymorning` skill | Experimental | Manifest passes `claude plugin validate`. |
| GitHub draft pull request (`cbm pr --create`) | Not tested | Requires the `gh` CLI. |
| npm registry package | Planned | Install from GitHub for now. |
| Parallel requirements | Planned | 0.1 is sequential by design. |
