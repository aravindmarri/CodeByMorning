# Examples

Each example is a small project plus a scripted session, so you can watch CodeByMorning work on that stack without an AI model. The agent's edits are pre-written and the report labels the run "simulated agent". The worktree, the builds, the test runs, the integrity checks, the commits and the report are real.

| Example | Stack | What it shows | Run |
| --- | --- | --- | --- |
| [ledger-lite](../demo) | JavaScript, node:test | A skipped test rejected, a failing claim rejected, a protected file reverted, a reviewer objection corrected, a blocked requirement, a pre-existing failure | `node bin/cbm.js demo` |
| [dotnet-inventory](dotnet-inventory) | C#, .NET 10, xUnit | A compile-and-test loop with a wrong first attempt, and a `[Fact(Skip = ...)]` rejected | `node examples/run-example.mjs dotnet-inventory` |

To see a finished report without running anything, look at [sample-report](sample-report): the HTML, Markdown and shareable JSON report of one `cbm demo` session, checked in.

The runner copies the project to a new temporary folder first, so nothing in this repository changes. That folder, with the session branch, records and report, is left in place and its path is printed at the end; delete it when you are done. `cbm demo` does the same and prints the path on its `Sample project` line.

The ledger-lite demo adds `config/production.json` to the protected paths for its own session, which is why the edit to that file is reverted. The file is not protected by default.

## Writing your own

A scripted session is a `script.json` with a plan, the steps for each requirement, and the reviewer's verdicts. Each step names an overlay folder whose files are copied over the worktree, and the claim the agent makes afterwards. See [dotnet-inventory/script/script.json](dotnet-inventory/script/script.json) and [docs/providers.md](../docs/providers.md).

To run CodeByMorning on a real project with a real assistant, see the [README](../README.md#use).

## Live trial with a real assistant

[live-trial](live-trial) is not simulated: it runs a bounded (20 minute) real Claude Code session on a disposable Node.js project with a CSV quoting bug, then checks the result with an acceptance test the agent never sees, and writes a summary that is safe to share. It uses your existing Claude Code sign-in and refuses to start without one: `node examples/live-trial/run.mjs`. `--simulate` checks the runner itself with a scripted agent.
