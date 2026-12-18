# How verification works

Use this when explaining a report to the user, or when they ask why something was rejected.

## What "verified" requires

For one attempt, all of:

1. Every verification command for the requirement exited 0, run by the engine.
2. The project's checks show no regression against the baseline recorded before the session (a previously passing check still passes; a previously failing check has no new failures; the number of test cases did not drop).
3. The integrity scan found nothing blocking: no deleted, skipped or focused tests, no removed assertions, no code that detects the test runner, no lowered thresholds, no edited check command.
4. No change to a protected path survived; such changes are reverted.

## Other statuses

- **Partially verified**: automated checks passed, but a manual step remains or the independent reviewer still disagrees.
- **Blocked**: needs something from the user. State exactly what.
- **Failed**: attempts ran out or the same failure repeated. The last attempt is saved as a patch in the evidence folder.
- **Deferred**: not attempted, because a dependency did not complete or time ran out.

## Things to say plainly

- Verified means the recorded checks passed. It does not mean the change is correct or secure. The user should still read the diff.
- Tests written in the same session as the code are weaker evidence than tests that existed before. The report lists new tests.
- Pre-existing failures are not caused by the session and are listed separately.
- A rejected attempt is the tool working, not a fault. "False done claims" counts the times the assistant said complete and the engine disagreed.

## Where the evidence is

`cbm review R#` lists each piece of evidence with the path to its log. `cbm review R# --diff` shows the change. Everything is under `.codebymorning/sessions/<id>/`.
