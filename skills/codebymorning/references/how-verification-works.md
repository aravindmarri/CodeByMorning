# How verification works

Use this when explaining a report to the user, or when they ask why something was rejected.

## What "verified" requires

For one attempt, all of:

1. The requirement has at least one verification command of its own and no manual step, and every command exited 0 when the engine ran it.
2. The project's checks show no regression against the baseline recorded before the session (a previously passing check still passes; a previously failing check has no new failures).
3. The integrity scan found nothing of severity high or critical: no deleted, skipped or focused tests, no removed test cases, no code that detects the test runner, no lowered thresholds, no deleted quality configuration, no edited check script, no added secret.

These do not reject an attempt; they are reported as medium findings for the user to review: assertions removed from a test file, new lint or type-check suppressions, other edits to quality configuration, and a drop in the total number of tests a check reports.
4. No change to a protected path survived; such changes are reverted.

## Other statuses

- **Partially verified**: automated checks passed, but a manual step remains, or the requirement has no verification command of its own, or a project check was already failing before the session without readable test results, or the independent reviewer still disagrees.
- **Implemented, not verified**: a change was committed, but there was no check at all to run, or the requirement's command fails on the finished branch. The engine does not retry it; requirements that depend on it can still proceed.
- **Blocked**: needs something from the user. State exactly what.
- **Failed**: attempts ran out or the same failure repeated. The last attempt is saved as a patch in the evidence folder.
- **Deferred**: not attempted, because a requirement it depends on was blocked, failed or deferred. Requirements not reached before the time limit stay pending, and the session is paused.

## Things to say plainly

- Verified means the recorded checks passed. It does not mean the change is correct or secure. The user should still read the diff.
- Tests written in the same session as the code are weaker evidence than tests that existed before. The report gives the net number of new tests, not their names; they are in the diff.
- Pre-existing failures are not caused by the session and are listed separately.
- A rejected attempt is the tool working, not a fault. "False done claims" counts the times the assistant said complete and the engine disagreed.

## Where the evidence is

`cbm review R#` lists each piece of evidence, and prints the path of the log for a check that failed. `cbm review R# --diff` shows the change. Every log is under `.codebymorning/sessions/<id>/evidence/`.
