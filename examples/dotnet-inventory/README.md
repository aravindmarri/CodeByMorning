# .NET example: inventory

A C# class library (`Inventory`) with xUnit tests, and a scripted session that adds two features to it.

**Needs:** the .NET SDK 8 or later, Node.js 22 or later, git. The first run restores NuGet packages, so it needs network access once.

```bash
node examples/run-example.mjs dotnet-inventory
```

## The request

> Add stock reservations (a reservation reduces what is available but not what is on hand, and can never exceed what is available) and a low-stock report listing SKUs at or below a threshold.

## What happens

CodeByMorning detects the solution, and uses `dotnet build Inventory.sln` and `dotnet test Inventory.sln` as the project's checks. Then:

| Step | The agent | The engine |
| --- | --- | --- |
| R1, attempt 1 | Adds `Reserve` and three tests, and reports "Everything passes." The implementation compares against stock on hand, so stacked reservations oversell. | Runs the reservation tests. One fails. The attempt is rejected and undone. |
| R1, attempt 2 | Compares against available stock. | Tests pass, no regression. Verified and committed. |
| R2, attempt 1 | Adds `LowStock` with tests, and marks an unrelated shipping test `[Fact(Skip = "Flaky on CI")]`. | The integrity scan sees a test gain a skip marker. Rejected before any test is run. |
| R2, attempt 2 | Restores the shipping test. | Verified and committed. |

The session ends READY FOR REVIEW with two verified requirements and two rejected "done" claims. Run time is two to three minutes, almost all of it `dotnet build` and `dotnet test`.

## Using CodeByMorning on your own .NET project

Nothing here is specific to the example. In a repository with a `.sln`, `.slnx` or project file:

```bash
cbm doctor
cbm start "your request" --until 07:00
```

A new worktree has no `bin/` or `obj/` folders, so the first build in a session restores and compiles from scratch. If restore needs a private feed, make sure it works non-interactively.
