# Verification

This page says exactly what "verified" means in a CodeByMorning report, and what it does not.

## What must be true

A requirement is marked **verified** only when all of these hold for the same attempt:

1. Every verification command attached to the requirement exited with code 0, run by the engine.
2. The project's checks show **no regression** against the baseline recorded before the session.
3. The integrity scan found nothing blocking in the attempt's diff.
4. No change to a protected path survived (such changes are reverted first).

The evidence for each point is a file: the command, its working directory, its exit code, its duration and its output. The report links to them.

## Baseline comparison

Checks are run once before any change. Afterwards:

- A check that passed before and fails now is a regression.
- A check that failed before and still fails is a regression only if it has failing tests that were not failing before, or more failures than before.
- Fewer test cases than before is a regression, so tests cannot be made to pass by removing them.
- A check that times out counts as failed.

Tests that were already failing are listed as pre-existing and are not blamed on the session.

## Integrity scan

Every attempt's diff is scanned. High-severity findings reject the attempt.

| Rule | What it catches |
| --- | --- |
| `test-deleted` | A test file was removed. |
| `test-skipped` | A test gained a skip, ignore, todo or focus marker (`.skip`, `.only`, `[Fact(Skip=...)]`, `@pytest.mark.skip`, `t.Skip`, `#[ignore]`, `@Disabled`, ...). |
| `tests-removed` | A test file has fewer test cases than before. |
| `assertions-removed` | A test file lost assertions without gaining any. |
| `test-aware-code` | Application code that asks whether it is running under a test runner. |
| `check-suppressed` | New lint, type-check or compiler-warning suppressions. |
| `quality-config-removed`, `quality-threshold-lowered`, `quality-config-changed` | Test, coverage, lint or CI configuration deleted, loosened or edited. |
| `check-command-changed` | The script behind a check command was edited (for example the `test` script in `package.json`). |
| `possible-secret` | Something that looks like a credential was added. |

`cbm audit --base main` runs the same scan on any branch without a session.

## Scope findings

| Rule | Action |
| --- | --- |
| `protected-path`, `outside-allowed-paths` | The change is reverted and reported. |
| `unplanned-file`, `config-changed`, `dependency-added` | Reported for your review. |
| `too-many-files`, `change-too-large` | Reported; a sign the work should be split. |

## Verification commands from a plan

A plan may come from an assistant that read your repository, and repository content can try to steer an assistant. So a command from a plan is run only if it starts with an allowed command, contains no shell operators, expansion or redirection, uses no flag that loads other code (`--require`, `--import`, `--config`, ...), and names no path outside the project. Anything else is downgraded to a manual step and listed in the report.

## Independent review

After the checks, a second assistant invocation reviews each verified requirement with read-only tools and none of the implementer's conversation. It answers approve, reject or uncertain, with a reason. A rejection triggers one corrective attempt. If the reviewer still disagrees afterwards, the requirement is reported as partially verified with both positions recorded.

The reviewer is an AI and can be wrong in both directions. Its verdict can lower a status. It can never raise one.

## What "verified" does not mean

- **Not correctness.** Passing tests prove what the tests test. If the tests are thin, or were written in the same session as the code, the evidence is thin too. The report shows which tests are new so you can read them first.
- **Not security.** No security review is performed.
- **Not completeness of the scan.** The integrity rules are patterns. They catch common ways of weakening checks, not every way. A determined or unlucky change can get past them.
- **Not intent.** The ledger records what the plan said, which is an interpretation of what you wrote.

Read the diff. The report is there to tell you where to look first.
