# Compatibility

Statuses: **Verified** means exercised by automated tests or a recorded end-to-end run. **Experimental** means implemented and partly tested, but not run end to end. **Planned** means not implemented. **Unsupported** means it will not work.

Last updated for 0.1.0.

## Operating systems and runtimes

| Environment | Status | Notes |
| --- | --- | --- |
| Windows 11, Node 22 and 24 | Verified | Development machine and CI |
| Ubuntu (GitHub Actions), Node 22 and 24 | Verified | CI |
| macOS (GitHub Actions), Node 22 and 24 | Verified | CI |
| Node 20 and earlier | Unsupported | Uses APIs from Node 22 |
| git 2.30 or later | Verified with 2.45 | Needs worktree support |

On Windows, very deep project paths can exceed the 260-character limit once a worktree is nested inside them. Set `worktreeDir` to a short path if builds fail with path-length errors.

## Project types

| Stack | Detection | Test-output parsing | End-to-end |
| --- | --- | --- | --- |
| JavaScript / TypeScript (node:test) | Verified | Verified | Verified (demo, scenario suite) |
| JavaScript / TypeScript (Jest, Vitest, Mocha) | Verified | Verified (unit tests) | Experimental |
| .NET (xUnit; `dotnet build`, `dotnet test`) | Verified | Verified | Verified ([example](../examples/dotnet-inventory)) |
| Python (pytest, unittest) | Experimental | Verified (unit tests) | Experimental |
| Go, Rust, Java (Maven), Swift | Experimental | Verified (unit tests) | Experimental |
| Anything else | Configure `checks` yourself | Exit codes only | Experimental |

When test output is not recognised, verification still works on exit codes. What is lost is the per-test comparison with the baseline.

## AI assistants

| Assistant | Status | Notes |
| --- | --- | --- |
| Claude Code (headless `claude -p`) | Experimental | Developed against 2.1.x. Failure handling (not signed in, usage limit, timeout, malformed output) is unit-tested. A complete unattended run has not been recorded for 0.1.0. |
| Simulated agent (`--script`) | Verified | For the demo, examples and tests. Always labelled in reports. |
| Codex CLI, Gemini CLI, Aider, OpenHands, others | Planned | See [providers.md](providers.md). |

## Integrations

| Integration | Status | Notes |
| --- | --- | --- |
| Claude Code plugin and `/codebymorning` skill | Experimental | Manifest passes `claude plugin validate`. |
| GitHub draft pull request (`cbm pr --create`) | Experimental | Requires the `gh` CLI. |
| npm registry package | Planned | Install from GitHub for now. |
| Parallel requirements | Planned | 0.1 is sequential by design. |
