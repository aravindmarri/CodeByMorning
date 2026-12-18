# How it works

CodeByMorning is a small engine that sits between you and an AI coding assistant. One rule shapes everything: **the assistant proposes, the engine verifies.** The assistant can write code and say what it thinks it did. Only the engine can change a requirement's status to verified, and only on evidence it produced itself.

## A session, step by step

1. **Readiness.** The engine checks that this is a git repository with a commit, detects the stack and its checks, and takes a fingerprint of your working tree so it can later prove it was left alone.
2. **Workspace.** It creates a new branch in a new git worktree. The branch is named `cbm/<slug>-<suffix>`, where the slug comes from the first words of the request and the suffix is the last four characters of the session id. All work happens there. Session records are written to `.codebymorning/` in the repository root, and two lines are added to `.git/info/exclude` so that session records and worktrees are not committed.
3. **Baseline.** It runs your `setup` commands, then the project's checks, before any change, and records the result, including the names of tests that already fail. `cbm plan` runs steps 1 to 4 and stops.
4. **Plan.** The assistant, with read-only tools, turns your request into a ledger: requirements with acceptance criteria, expected files, dependencies and a command that would prove each one. The engine normalises the plan and treats it as untrusted input. You can supply the plan yourself with `--plan`.
5. **Work.** For each requirement, in dependency order:
   - The assistant gets one requirement, its criteria, the constraints, and the feedback from any earlier rejected attempt. It starts with a fresh context each time.
   - **Scope check.** If the assistant committed or switched branch, the engine first puts HEAD back on the session branch at the last checkpoint and keeps the files, so the change is judged like any other. Changes to protected paths or outside allowed paths are reverted, and new git-ignored files outside the usual dependency and build-output directories are removed. Unplanned files and new dependencies are recorded.
   - **Integrity check.** The diff is scanned for weakened tests and checks. A blocking finding rejects the attempt.
   - **Verification.** The engine runs the requirement's commands and the project's checks and compares them with the baseline.
   - If everything holds, the engine commits a checkpoint and sets the status (see the ledger below; verified needs an acceptance command of the requirement's own). If not, nothing is committed: the rejected change stays in the worktree, and the next attempt is told why it was rejected and that its files are still there. When a requirement runs out of attempts, what is left is saved as a patch and the worktree returns to the last checkpoint.
6. **Final verification** of the whole branch.
7. **Independent review.** A separate assistant invocation, read-only and without the implementer's context, compares the diff of each verified or partially verified requirement with its criteria. A rejection triggers one corrective round, which is verified like any other attempt.
8. **Report.** Terminal, Markdown, HTML, JSON and a pull request description, all generated from recorded state.

## The ledger

| Status | Meaning |
| --- | --- |
| Pending | Not started. |
| In progress | Being worked on now. |
| Verified | The requirement has at least one acceptance command and no manual step, every acceptance command passed, the project checks show no regression, and no blocking integrity finding exists. |
| Partially verified | Automated checks passed, but the requirement has a step only a person can confirm, or has no acceptance command of its own (only the project checks ran), or a project check was already failing before the session without readable test results, or the reviewer still disagrees, or an unresolved blocking finding touches its files. |
| Implemented, not verified | A change was committed but there is no evidence for it: the project has no checks at all and the requirement has no acceptance command, or its acceptance command passed at its own checkpoint and fails on the finished branch. This is an end state for the run: the work is on the session branch, requirements that depend on it can proceed, and only a person can confirm it. |
| Blocked | Cannot proceed without something from you: a credential, a decision, access. |
| Failed | The attempts ran out, or the same failure kept repeating. The last attempt is saved as a patch. |
| Deferred | Not attempted, because a requirement it depends on was blocked, failed or deferred. |

Every status change is recorded with a time and a reason. Requirements that were not reached before the time limit stay Pending; the session is then paused, not finished.

## Stopping conditions

A session ends when the ledger is done, the time budget is used, you run `cbm stop`, or the assistant becomes unavailable. It also pauses if the worktree's `.git` file is found changed, because the engine then refuses to run git there. A requirement is abandoned early when two attempts produce the same diff, the same failure or no change at all, because a third identical attempt is unlikely to help. It is also abandoned when an attempt takes the session's total change over `limits.maxChangedFiles` or `limits.maxChangedLines`.

## Checkpoints and recovery

State is written after every step to `.codebymorning/sessions/<id>/session.json`, atomically, with a checksum and a backup copy. Each verified requirement is a commit. If the process dies, `cbm resume` reloads the state, discards whatever half-finished edits are in the worktree, returns to the last checkpoint and carries on. The time between the last saved state of a run that died and the resume is not counted as working time. If the state file is damaged, the backup is used.

When the assistant reports a usage limit while implementing a requirement, the engine reads the reset time if one is given in a form it can read with certainty: an epoch, an ISO timestamp with an offset, or a time of day with minutes or am/pm, optionally followed by `UTC`, `GMT` or an IANA zone name such as `America/New_York`. A time with a zone abbreviation such as `PST`, or with a date, is treated as no reset time. If the reset falls inside the session's time budget and within `limits.maxUsageWaitMinutes`, the engine waits, for at least 60 seconds. It waits at most three times in a row for one requirement. In every other case it pauses and tells you to resume later: when no readable reset time is given, when the wait would be too long, after a third wait in a row did not help, and when the limit is hit during planning. Rate-limit and overload errors from the assistant are handled as a usage limit with no reset time, so they pause the session too. A limit hit during the review does not pause the session; the review is skipped and the report says it did not run.

## What runs where

| Step | Uses the AI assistant | Deterministic code |
| --- | --- | --- |
| Readiness, baseline, scope, integrity, verification, checkpoints, reports, `audit` | | Yes |
| Planning | Yes (or your plan file) | Normalised and validated by the engine |
| Implementation | Yes | |
| Review | Yes | Verdicts recorded by the engine |

## Files

```text
.codebymorning/
  config.json                 your settings (optional)
  templates/                  your request templates (optional)
  sessions/<id>/
    session.json              the ledger and everything the report is built from
    events.jsonl              timeline
    session.json.bak          the previous good copy of session.json
    evidence/                 one log per check run, the assistant's raw replies, patches
    report/                   report.md, report.html, report.json, pull-request.md
    engine.log                output of a detached run
  worktrees/<id>/             the session's worktree
```
