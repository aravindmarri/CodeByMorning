# Live trial, 2026-12-18: a real Claude Code session

The first complete CodeByMorning session with a real model. Run with [`examples/live-trial`](../../../examples/live-trial) by the maintainer, on their own Claude subscription, in a disposable copy of the trial project.

| | |
| --- | --- |
| Assistant | Claude Code 2.1.332 (`claude -p`), signed in with a subscription; no API key |
| CodeByMorning | 0.1.0, commit `f5d912a`, no uncommitted changes |
| Machine | Windows 11, Node 24.22.3 |
| Request | Make `toCsv` write valid RFC 4180 CSV for commas, quotes and line breaks; keep everything else; add tests ([request.txt](../../../examples/live-trial/request.txt)) |
| Time budget | 20 minutes; used 182 seconds |

## Two separate results

**The trial: accepted.** Its checks run outside CodeByMorning, on a clone of the session branch:

- Hidden acceptance test (never copied into the trial repository): 1 of 5 before the session, 5 of 5 after.
- The project's own tests: 13 of 13 pass (3 before the session).
- The session finished on its own with exit code 0, before the time limit.
- The trial checkout was not touched: same commit, still on `main`, no changes.

**CodeByMorning's own verdict: NEEDS ATTENTION, 0 of 3 requirements verified, 3 partially verified.** Every automated check passed and the independent review approved all three requirements. No claim was false, nothing was reverted, and nothing was blocked. Each requirement stayed *partially verified* because the plan gave it a step with no command ("Reviewer confirms…"), and a step only a person can confirm can never make a requirement *verified*.

An accepted trial does not make the requirements verified. Both results are reported, and neither is folded into the other.

## Why every requirement needed a person, and what changed

The three human steps asked a reviewer to confirm:

1. The escaping rule in the code. The test file already asserts exact output for each case.
2. The three original tests were not edited and the `toCsv` signature is unchanged. The engine already detects edited, skipped or deleted tests on every change, and a signature check fits in a test.
3. The new tests cover all three cases. Writing and running those tests checks that, and the independent reviewer reads every change.

None of these needs a person. After this trial, the planning prompt tells the assistant which checks the engine runs without being asked. It also says that exact output, signatures and unchanged behaviour belong in tests, and that a step without a command is only for what a person must judge (design, wording, sign-in, external services, the developer's own decisions). Genuine human steps are still allowed and still keep a requirement below *verified*. Whether a later real run plans fewer human steps has not been measured yet.

## Files

| File | What it is |
| --- | --- |
| [live-trial-summary.json](live-trial-summary.json) | The trial's own summary, as written by `run.mjs` |
| [report/report.html](report/report.html), [report/report.md](report/report.md) | The morning report CodeByMorning wrote |
| [changes.diff](changes.diff) | The three checkpoint commits on the session branch |
| [events.jsonl](events.jsonl) | The session's event log |
| [evidence/](evidence) | Every check log and each agent's answer |

## What was removed before publishing

- Local paths were replaced with `<worktree>`, `<trial-repo>`, `<trial-dir>`, `<tmp>` and `<home>`.
- From each agent output, only the agent's final answer is kept. Claude Code's session ids, usage and cost figures, request ids and account fields were dropped, along with the tool-call stream.
- The Claude Code settings, guard configuration and `session.json`, which hold local paths and configuration, are not included.

[`tests/live-trial.test.ts`](../../../tests/live-trial.test.ts) fails if any file here contains a home-folder path, an email address, or a session-id, cost or sign-in field.
