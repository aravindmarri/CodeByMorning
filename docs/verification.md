# Verification

This page says exactly what "verified" means in a CodeByMorning report, and what it does not.

## What must be true

A requirement is marked **verified** only when all of these hold for the same attempt:

1. The requirement has at least one verification command of its own and no manual step, and every one of those commands exited with code 0 when the engine ran it.
2. The project's checks show **no regression** against the baseline recorded before the session.
3. The integrity scan found nothing blocking in the attempt's diff.
4. No change to a protected path survived (such changes are reverted first).
5. No project check that still fails was already failing at baseline without readable test results (see the baseline comparison below).

A requirement with no verification command of its own is at most **partially verified**, even when every project check passes. That includes `--focus` without `--check` and any planned requirement whose command was downgraded to a manual step. After the last requirement, every verified requirement's commands are run again on the finished branch; one that fails there is downgraded to **implemented, not verified**.

The evidence for each point is a file: the command, its working directory, its exit code, its duration and its output. The Markdown and HTML reports link to each log. The logs are in `.codebymorning/sessions/<id>/evidence/`, and `cbm review R#` prints the path of the log for each failed check.

## Baseline comparison

Checks are run once before any change. Afterwards:

- A check that passed before and fails now is a regression.
- A check that failed before and still fails is a regression if it has failing tests that were not failing before, or more failures than before. It is also a regression if it now times out when it did not at baseline, can no longer be run when it could at baseline, or no longer reports test results when the baseline run did.
- A check that failed at baseline without readable test results, and still fails, gives nothing to compare. The attempt is not rejected for it, but the requirement is capped at **partially verified**, and the report says which check could not be compared. A tool that was missing both at baseline and now does not cap anything; it is reported as unavailable.
- If a check reports fewer tests in total than at baseline, a medium `fewer-tests` finding is added to the report. This does not reject the attempt. Removing test cases from an existing test file is caught separately by the `tests-removed` integrity rule, which does reject it.
- A check that times out counts as failed.
- Test results are read from every line of output that a runner's summary or failure list could be on, collected while the check runs, so a summary is found however much output comes before or after it. The evidence log keeps at most the first and last 1,000,000 characters of the output. If even the result lines exceed 2,000,000 characters, some were dropped, and a check that failed at baseline and still fails is not compared: the requirement is capped at **partially verified** and the reason says its output was too long to read in full.
- A check that runs past its timeout is stopped together with every process it started. Elsewhere than Windows the process group is asked to stop first and killed 2 seconds later if it has not.

Tests that were already failing are listed as pre-existing and are not blamed on the session.

## Integrity scan

Every attempt's diff is scanned. A finding of severity high or critical rejects the attempt: nothing is committed and the assistant is told what was found. A medium finding does not reject anything; it is listed in the report under what needs your attention, and the requirement can still end verified and the session READY FOR REVIEW.

| Rule | Severity | Effect | What it catches |
| --- | --- | --- | --- |
| `test-deleted` | high | Rejects | A test file was removed, or renamed to a path where it no longer counts as a test file. |
| `test-skipped` | high | Rejects | A test file gained a skip, ignore, todo, expected-failure or focus marker. Examples: `.skip`, `.only`, `t.skip()`, `t.todo()`, `this.skip()`, a `{ skip: true }` or `{ todo: true }` option, `test.failing`, `it.fails`, `skipIf`, `runIf`, `todoIf`, `[Fact(Skip=...)]`, `@pytest.mark.skip`, `@unittest.expectedFailure`, `t.Skip`, `#[ignore]`, `@Disabled`. A marker that appears only inside a string or a comment does not count. |
| `tests-removed` | high | Rejects | An existing test file has fewer test cases than before. A commented-out test counts as removed. Rows of a table-driven test are counted when they are written out (`it.each`, `pytest.mark.parametrize`, `[Theory]` with `[InlineData]`), and a test that moved unchanged to another test file in the same change is not counted as removed. |
| `assertions-removed` | medium | Reported | An existing test file has fewer assertions than before, with no test case removed. Commented-out and moved assertions are counted the same way as test cases. |
| `test-aware-code` | high | Rejects | Application code that asks whether it is running under a test runner. Not raised for prose files (`.md`, `.rst`, `.txt` and similar) or for `conftest.py`. A `NODE_ENV` comparison counts only when it is compared with the literal `'test'` or `'testing'`. |
| `check-suppressed` | medium | Reported | New lint, type-check or compiler-warning suppressions. |
| `quality-config-removed` | high | Rejects | A test, coverage, lint or CI configuration file was deleted. |
| `quality-threshold-lowered` | high | Rejects | Any single coverage threshold was lowered or removed, even if others were raised, or a strictness setting was turned off. |
| `quality-config-changed` | medium | Reported | A test, coverage, lint or CI configuration file was edited in some other way. |
| `check-command-changed` | high | Rejects | The `test`, `lint`, `typecheck` or `build` script in any `package.json`, at the root or below it, was changed or removed. |
| `possible-secret` | critical, or medium for a generic `password = ...` style assignment | Rejects when critical | Something that looks like a credential was added. The generic assignment pattern is ignored in test files. |
| `diff-incomplete` | high | Caps at partially verified | The diff is longer than the 32,000,000 characters that are read for scanning, so part of it was not checked. The files that were read whole are still scanned. In a session the attempt is not rejected for this, but the requirement cannot end **verified**, and the finding stays open. `cbm audit` treats it as blocking (exit code 1) and never reports such a branch as clean. |

The severities are set in [`src/core/integrity.ts`](../src/core/integrity.ts).

`cbm audit --base main` runs the same scan, and the scope scan below, on the commits of any branch without a session. It exits with code 1 when it finds anything of severity high or critical. The session size limits (`too-many-files`, `change-too-large`) are reported by the audit as low findings that suggest reviewing the change in parts, so they do not block it.

## Scope findings

| Rule | Severity | Effect |
| --- | --- | --- |
| `protected-path`, `outside-allowed-paths` | high | The file is restored to its state at the last checkpoint before anything else is checked, and the finding is recorded as reverted. The rest of the attempt continues. For a rename into or out of such a path, both the old and the new path are reported and reverted. A new git-ignored file that matches a protected path is removed and reported under `protected-path` too. |
| `ignored-file-created` | medium | A file that git ignores appeared during the attempt, so no diff would show it. It is removed before verification and the finding is recorded as reverted. New entries in common dependency and build-output directories (`node_modules`, `dist`, `build`, `bin`, `obj`, `target`, `coverage` and similar) are left alone and not reported. |
| `diff-suppressed` | medium | A `.gitattributes` rule switches the diff off for a changed file. The file is scanned and shown as text regardless, and the finding is reported for your review. |
| `too-many-files`, `change-too-large` | high | The attempt is rejected and the requirement is marked failed. The limits apply to the session's whole change so far (`limits.maxChangedFiles`, `limits.maxChangedLines`). Split the work. |
| `dependency-added` | medium, or info when `allowNewDependencies` is true | Reported for your review. |
| `config-changed` | low | Recorded as an open finding. It is not listed under what needs your attention. |
| `unplanned-file` | info | Recorded in `session.json`. It is not counted as an open finding, and `cbm review` lists it only on the page of the requirement it belongs to. Raised only when the plan lists expected files. |

The severities are set in [`src/core/scope.ts`](../src/core/scope.ts), except `ignored-file-created`, which is raised in [`src/core/engine.ts`](../src/core/engine.ts).

Path patterns (`protectedPaths`, `allowedPaths`) are matched without regard to letter case on Windows and macOS, where `.ENV` and `.env` are the same file. For the size limits, a renamed file counts only the lines that changed in it.

## Engine findings

These are raised by the engine itself, not by a scan of the diff. The severities are set in [`src/core/engine.ts`](../src/core/engine.ts).

| Rule | Severity | Effect |
| --- | --- | --- |
| `worktree-git-file-changed` | critical | The worktree's `.git` file no longer names a git directory outside the worktree. Git commands there are refused and the session pauses. Review the worktree by hand. |
| `agent-moved-head` | low | The assistant committed, switched branch or detached HEAD. The session branch is put back at the last checkpoint with the files kept, so the change is verified and committed like any other. Recorded as reverted. |
| `fewer-tests` | medium | A check reports fewer tests in total than at baseline. Reported; does not reject. |
| `review-rejected` | high | The independent reviewer does not accept a requirement and the corrective attempt did not change that. The requirement is reported as partially verified. |
| `review-uncertain` | medium | The independent reviewer could not decide about a requirement. Reported. |

## Verification commands from a plan

A plan may come from an assistant that read your repository, and repository content can try to steer an assistant. So a command from a plan is run only if it starts with an allowed command, contains no shell operators, expansion or redirection, uses only options from a short list that select or report on tests (such as `--filter`, `-t`, `-k`, `-run`, `--nologo`), and names no path outside the project. A package script run through `npm run`, `pnpm run` or `yarn run` must be one of the session's checks or be named like a test, lint, type-check or build script; `mvn` and Gradle are limited to a short list of test and build goals; no argument may start with `@`; and names that sound like a deploy, publish, release, push, migration or reset are refused. Anything else is downgraded to a manual step and listed in the report. The full rules are in [safety.md](safety.md#verification-commands-from-a-plan).

## Independent review

After the checks, a second assistant invocation reviews each verified or partially verified requirement with read-only tools and none of the implementer's conversation. It answers approve, reject or uncertain, with a reason. A rejection triggers one corrective attempt. If the reviewer still disagrees afterwards, the requirement is reported as partially verified with both positions recorded. If the corrective attempt is interrupted (a pause, a stop, a usage limit), the earlier checkpoint is kept and the requirement is likewise left partially verified with an open `review-rejected` finding.

When the review is enabled but did not cover the latest commit of a verified requirement, the report carries a note that names the requirement and says its checks passed but no reviewer looked at that change.

The reviewer is an AI and can be wrong in both directions. Its verdict can lower a status. It can never raise one.

## What "verified" does not mean

- **Not correctness.** Passing tests prove what the tests test. If the tests are thin, or were written in the same session as the code, the evidence is thin too. The report shows the net number of new tests, not their names; find them in the diff (`cbm review R# --diff`) and read them first.
- **Not security.** No security review is performed.
- **Not completeness of the scan.** The integrity rules are patterns. They catch common ways of weakening checks, not every way. A determined or unlucky change can get past them.
- **Not intent.** The ledger records what the plan said, which is an interpretation of what you wrote.

Read the diff. The report is there to tell you where to look first.
