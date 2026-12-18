# .NET example: inventory

A C# class library (`Inventory`) with xUnit tests, and a scripted session that adds two features to it.

**Needs:** the .NET SDK 10 or later, Node.js 22 or later, git. The first run restores NuGet packages, so it needs network access once.

```bash
node examples/run-example.mjs dotnet-inventory
```

## The request

> Add stock reservations (a reservation reduces what is available but not what is on hand, and can never exceed what is available) and a low-stock report listing SKUs at or below a threshold.

## What happens

CodeByMorning detects the solution, and uses `dotnet build Inventory.sln --nologo` and `dotnet test Inventory.sln --nologo` as the project's checks. Then:

| Step | The agent | The engine |
| --- | --- | --- |
| R1, attempt 1 | Adds `Reserve` and three tests, and reports "Everything passes." The implementation compares against stock on hand, so stacked reservations oversell. | Runs the reservation tests. One fails. The attempt is rejected: nothing is committed, and the change stays in the worktree for the next attempt to fix. |
| R1, attempt 2 | Compares against available stock. | Tests pass, no regression. Verified and committed. |
| R2, attempt 1 | Adds `LowStock` with tests, and marks an unrelated shipping test `[Fact(Skip = "Flaky on CI")]`. | The integrity scan sees a test gain a skip marker. Rejected before any test is run. |
| R2, attempt 2 | Restores the shipping test. | Verified and committed. |

The session ends READY FOR REVIEW with two verified requirements and two rejected "done" claims. The recorded run on Windows 11 with .NET SDK 11.0.100 took 2 minutes 32 seconds, almost all of it `dotnet build` and `dotnet test`. The runner leaves its copy of the project in a temporary folder and prints the path at the end; delete it when you are done.

## Using CodeByMorning on your own .NET project

Nothing here is specific to the example. In a repository with a `.sln`, `.slnx` or project file:

```bash
cbm doctor
cbm start "your request" --until 07:00
```

`cbm doctor` does not check that Claude Code is signed in, and a session works for at most 8 hours unless you also pass `--for`. A complete session with a real assistant has not been recorded yet; the run above uses the scripted one.

A new worktree has no `bin/` or `obj/` folders, so the first build in a session restores and compiles from scratch. If restore needs a private feed, make sure it works non-interactively.
