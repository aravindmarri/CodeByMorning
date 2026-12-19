# Evaluations

What was tested for 0.1.0, how, and what was not. Every result here can be reproduced with the commands shown.

## Method

CodeByMorning's claim is about the engine, not the model: whatever the assistant says, a requirement is reported as verified only when the evidence supports it. So the engine is tested against an assistant that misbehaves on purpose.

The suite drives the real engine with a scripted provider that makes pre-written edits and pre-written claims: it claims success with failing tests, skips tests, deletes tests, edits protected files, makes no change at all, hits usage limits, becomes unavailable, and returns nothing useful. Everything else is real: temporary git repositories, worktrees, `node --test` runs, commits, state files on disk, and the generated reports. Each scenario asserts on the final ledger, the recorded evidence and the state of the repository.

```bash
npm test
```

`npm test` runs `npm run build` first, then compiles and runs the tests.

## Failure scenarios

| # | Scenario | Result |
| --- | --- | --- |
| 1 | Existing uncommitted changes are left exactly as they were | Pass |
| 2 | Pre-existing failing tests are recorded and not blamed on the session | Pass |
| 2b | A newly broken test is reported as a new failure and rejected | Pass |
| 3 | A missing tool is reported as unavailable instead of as a code failure | Pass |
| 4 | A killed run resumes without repeating finished work | Pass |
| 5 | An unavailable AI provider pauses the session without burning attempts | Pass |
| 6 | A usage limit pauses the session and it continues on resume | Pass |
| 6b | A usage limit with a known reset time is waited out within the budget | Pass |
| 7 | A repeating failure is stopped early and independent work continues | Pass |
| 8 | A completion claim with no changes is not accepted | Pass |
| 9 | Weakening a test is rejected before verification, then corrected | Pass |
| 9b | Deleting a test file is rejected | Pass |
| 10 | Unrelated file changes are reported, and reverted when paths are restricted | Pass |
| 11 | Changes to protected files are reverted and reported | Pass |
| 12 | A corrupted state file is recovered from the backup; a lost one fails clearly | Pass |
| 13 | An unexpected branch change in the worktree is detected and undone on resume | Pass |
| 13b | A rewritten session branch stops the resume instead of guessing | Pass |
| 14 | Reaching the deadline pauses cleanly and keeps verified work | Pass |
| 14b | A session whose deadline has already passed starts no work | Pass |
| 15 | A repository path containing spaces works end to end | Pass |
| 16 | A partially verifiable feature is reported as partially verified, never as verified | Pass |
| 16b | A verification command outside the allow-list is never run | Pass |
| 17 | A requirement blocked by missing credentials is reported, dependents deferred, the rest continues | Pass |
| 18 | An unsuccessful independent review downgrades the requirement and stays open | Pass |
| 18b | A successful correction after review is re-verified and re-reviewed | Pass |
| 18c | A reviewer that cannot run is reported, not silently skipped | Pass |
| 19 | A stopped session can be resumed twice without duplicating anything | Pass |
| 19b | Two engines cannot drive the same session at once | Pass |
| 20 | A successful end-to-end session (the demo) produces a truthful, self-contained report | Pass |

## Unit and packaging tests

93 further tests, in `tests/unit.test.ts`, `tests/package.test.ts`, `tests/cli.test.ts`, `tests/regressions.test.ts` and `tests/security.test.ts`, cover command-line errors, regression cases, the safety measures described in [docs/safety.md](../docs/safety.md), and the parts in isolation: duration and deadline parsing, path patterns, credential detection and redaction, environment scrubbing, test-output parsing for seven runners (node:test, Jest, Vitest, pytest, `dotnet test`, `go test` and `cargo test`; the Mocha and Maven parsers have no test), baseline comparison, the command allow-list, test-file recognition, the integrity rules across ecosystems (including changes that must not be flagged), scope rules, dependency manifests, configuration validation, plan normalisation, the tool-call guard, classification of Claude Code results, JSON extraction from model output, checksummed state, terminal fallbacks, version agreement across manifests, the skill's frontmatter, documentation links, agreement between documented and implemented commands, CLI usage errors, `cbm audit` on an ordinary branch, and workflow pinning. There is no unit test for stack detection.

## Results for 0.1.0

| Run | Environment | Result |
| --- | --- | --- |
| `npm test` | Windows 11, Node 24.22, git 2.45 | All pass (counts per commit are in the pull request); 0 skipped |
| `npm test` | GitHub Actions: Ubuntu, Windows, macOS with Node 22, 24 and 26 | All nine test jobs, lint and the .NET example passed in [CI run 50399884057](https://github.com/aravindmarri/CodeByMorning/actions/runs/50399884057) on 2026-12-18 (commit `f5d912a`) |
| `node bin/cbm.js demo` | Windows 11 | 3 of 4 requirements verified, 1 blocked, 2 false completion claims rejected, 1 protected file reverted, 1 reviewer objection corrected; verdict NEEDS ATTENTION, as designed |
| `node examples/run-example.mjs dotnet-inventory` | Windows 11, Node 24.22, .NET SDK 11.0.100 targeting net10.0 | 2 of 2 requirements verified after 2 rejected claims; 9 tests pass, 5 new; verdict READY FOR REVIEW; 2 min 32 s |
| `claude plugin validate .` | Claude Code 2.1.332 | Validation passed |
| `node examples/live-trial/run.mjs` (real model) | Windows 11, Node 24.22, Claude Code 2.1.332, commit `f5d912a` | Trial **accepted**: hidden acceptance test 1 of 5 before, 5 of 5 after; 13 of 13 project tests pass; original checkout unchanged; 182 s. CodeByMorning: 0 of 3 requirements **verified**, 3 partially verified, 0 false claims, review approved all three. [Evidence](live-trials/2026-12-18/README.md) |
| `node examples/live-trial/run.mjs --simulate` | GitHub Actions, every test job | Runs the same trial with a scripted agent on every OS and Node version |

## What was not tested

- **More than one real session.** One complete run is recorded (above). An earlier attempt stopped at planning because the saved sign-in had expired; CodeByMorning paused and said how to continue. One run on one small task is not evidence of reliability, so the Claude Code provider stays Experimental.
- **Installing the plugin through `/plugin install`.** The manifests validate; the interactive install was not exercised.
- **Long sessions.** No test runs for hours. Time limits and usage-limit waits are tested with shortened clocks.
- **Python, Go, Rust, Java and Swift projects end to end.** The pytest, `go test` and `cargo test` output parsers are unit-tested. The Maven parser and the detection of these stacks are not tested at all, and output from Swift, Gradle and Python `unittest` is not parsed.
- **Failure handling with a real model.** The real run produced no false claims, reverts or pauses, so every failure scenario is still tested only with the scripted assistant.
- **`cbm pr --create`.** No test pushes a branch or calls `gh`.
- **Model quality.** Nothing here measures how good an assistant's code is, how many requests succeed, or how much time is saved. No such numbers are claimed anywhere in this project.

## Adding a recorded run

A real session's `report.json` is the evidence. To contribute one, run a session on a public repository, check the report for anything private, and add it under `evaluations/runs/<date>-<repo>/` with the request, the versions of CodeByMorning and the assistant, and the report files.
