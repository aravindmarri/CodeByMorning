# Sharing reports

A session's records are written for you, not for the public. They quote your request, your file names, your test output and parts of your code. Before you attach anything to an issue, a discussion or a chat, use `cbm report --share` and read what it wrote.

## What each file contains

Everything lives under `.codebymorning/sessions/<id>/` in the repository you ran the session in.

| File | Contains | Safe to post publicly? |
| --- | --- | --- |
| `report/report.share.json` | Written by `cbm report --share`. Statuses, counts, rule ids, timings and versions only; see below. | Yes, after you have read it |
| `report/report.json` | The full report model: the request text, requirement titles and acceptance criteria, file paths, commit hashes and subjects, check commands, evidence summaries, finding messages and details, review reasons, branch names and the diff of every requirement. | No |
| `report/report.md`, `report/report.html` | The same content as `report.json`, formatted. The HTML report includes the diffs. | No |
| `report/pull-request.md` | A pull request description built from the same content. | No |
| `evidence/*.log` | The raw output of every check and acceptance command, including the absolute working directory (`# cwd:`), test names, stack traces with absolute paths, and whatever your tests print. | No |
| `evidence/*.patch` | Rejected or interrupted attempts, saved as diffs of your code. | No |
| `session.json`, `events.jsonl` | The complete session state: the absolute path of the repository, the configuration, the request, every attempt and its summary. | No |

Paths in the reports are written relative to the repository, and text that looks like a credential is redacted from logs, patches and reports (see [safety.md](safety.md)). That redaction looks for known token formats. It does not remove names, email addresses, host names, project code names or source code.

## What `cbm report --share` keeps and removes

`cbm report --share` rebuilds the report from the recorded session, writes `report/report.share.json` next to the other report files and prints its path. It does not print the report itself and cannot be combined with `--format`, `--json` or `--open`.

The file is built from an allow-list: only the fields below are copied, and each string is either a fixed placeholder or a value checked against a closed list. A field added to the report later is left out until it is added to the allow-list on purpose. The test in `tests/share.test.ts` fails if the output has a key that is not on the list.

Kept:

- CodeByMorning version, operating system family (`windows`, `macos`, `linux` or `other`) and Node.js version
- Provider kind (`claude-code`, `scripted` or `other`) and whether the agent was simulated
- Session mode, status, pause reason, verdict label, productive time, elapsed time, resume count, attempt count, rejected "done" claims, critical issue count, whether the review ran, whether your checkout was left untouched
- Requirement counts by status, and for each requirement: a placeholder id (`R1`, `R2`, ...), status, priority, dependencies (as placeholder ids), attempts, the agent's claim (`complete`, `partial`, `blocked`), the number of command and manual verification steps, passed and failed evidence counts, commit and file counts
- For each project check: a placeholder name (`check-1`, ...), the before and after result in the fixed shapes the report uses (`9 passed, 1 failed`, `failed (exit 2)`, `timed out`, ...)
- Test counts before and after, and the number of pre-existing and new failures
- For each changed file: a placeholder name that keeps the extension (`file-1.ts`), the change type, lines added and deleted
- For each finding: rule id (such as `test-skipped`), severity, source, resolution and the placeholder id of its requirement
- For each review round: whether the reviewer was simulated and how many requirements it approved, rejected or was unsure about
- Agent call count, usage-limit hits and the reported cost in US dollars

Removed: the request text, the greeting name, the repository name, requirement ids and titles, acceptance criteria, verification descriptions and commands, evidence summaries and logs, file paths, commit hashes and subjects, branch names, the session id, timestamps, finding messages and details, review reasons, planning notes, recommended next actions, reproduce commands, limitations text, diffs, and every local path. Anything outside the closed lists above becomes `other` or `unknown` rather than being copied.

## Check it by hand

`--share` removes text, but the numbers that remain still describe your project. Before you attach the file:

1. Open it and read it. It is short.
2. Search it for your user name, your company or client name, your project's code name and your machine's name. None should appear; if one does, do not post the file and report the problem privately (see [SECURITY.md](../SECURITY.md)).
3. Decide whether the counts are fine to share: number of requirements, files changed, lines added and the reported cost.

Never attach `report.json`, `report.md`, `report.html`, `pull-request.md`, evidence logs or patches, `session.json`, `events.jsonl` or a diff from a private repository to a public issue. If a maintainer needs a specific log line, copy that line by hand and replace anything private in it. If the problem only shows up with your code, describe it, or reproduce it on a small public project or with `cbm demo`.

## A sample

[examples/sample-report](../examples/sample-report) has a morning report from the bundled demo (a scripted agent on a sample project), with its HTML, Markdown and share files side by side, so you can see what each one contains before you run a session of your own.
