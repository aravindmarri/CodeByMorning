# How it works

CodeByMorning is a small engine that sits between you and an AI coding assistant. One rule shapes everything: **the assistant proposes, the engine verifies.** The assistant can write code and say what it thinks it did. Only the engine can change a requirement's status to verified, and only on evidence it produced itself.

## A session, step by step

1. **Readiness.** The engine checks that this is a git repository with a commit, detects the stack and its checks, and takes a fingerprint of your working tree so it can later prove it was left alone.
2. **Workspace.** It creates a new branch (`cbm/<slug>-<id>`) in a new git worktree. All work happens there.
3. **Baseline.** It runs the project's checks before any change and records the result, including the names of tests that already fail.
4. **Plan.** The assistant, with read-only tools, turns your request into a ledger: requirements with acceptance criteria, expected files, dependencies and a command that would prove each one. The engine normalises the plan and treats it as untrusted input. You can supply the plan yourself with `--plan`.
5. **Work.** For each requirement, in dependency order:
   - The assistant gets one requirement, its criteria, the constraints, and the feedback from any earlier rejected attempt. It starts with a fresh context each time.
   - **Scope check.** Changes to protected paths or outside allowed paths are reverted. Unplanned files and new dependencies are recorded.
   - **Integrity check.** The diff is scanned for weakened tests and checks. A blocking finding rejects the attempt.
   - **Verification.** The engine runs the requirement's commands and the project's checks and compares them with the baseline.
   - If everything holds, the engine commits a checkpoint and marks the requirement verified. If not, the attempt is undone and the reasons go into the next attempt.
6. **Final verification** of the whole branch.
7. **Independent review.** A separate assistant invocation, read-only and without the implementer's context, compares each verified requirement's diff with its criteria. A rejection triggers one corrective round, which is verified like any other attempt.
8. **Report.** Terminal, Markdown, HTML, JSON and a pull request description, all generated from recorded state.

## The ledger

| Status | Meaning |
| --- | --- |
| Pending | Not started. |
| In progress | Being worked on now. |
| Verified | Every verification command passed, the project checks show no regression, and no blocking integrity finding exists. |
| Partially verified | Automated checks passed, but something remains that only a person can confirm, or the reviewer still disagrees. |
| Blocked | Cannot proceed without something from you: a credential, a decision, access. |
| Failed | The attempts ran out, or the same failure kept repeating. The last attempt is saved as a patch. |
| Deferred | Not attempted: a requirement it depends on did not complete, or time ran out. |

Every status change is recorded with a time and a reason.

## Stopping conditions

A session ends when the ledger is done, the time budget is used, you run `cbm stop`, or the assistant becomes unavailable. A requirement is abandoned early when two attempts produce the same diff or the same failure, because a third identical attempt is unlikely to help.

## Checkpoints and recovery

State is written after every step to `.codebymorning/sessions/<id>/session.json`, atomically, with a checksum and a backup copy. Each verified requirement is a commit. If the process dies, `cbm resume` reloads the state, discards whatever half-finished edits are in the worktree, returns to the last checkpoint and carries on. If the state file is damaged, the backup is used.

When the assistant reports a usage limit, the engine reads the reset time if one is given. If the reset falls inside the session's time budget it waits; otherwise it pauses and tells you to resume later.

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
    evidence/                 one log per check run, the assistant's raw replies, patches
    report/                   report.md, report.html, report.json, pull-request.md
  worktrees/<id>/             the session's worktree
```
