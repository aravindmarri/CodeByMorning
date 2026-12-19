# Sample morning report

A real report from the bundled demo, checked in so you can see one without installing anything.

**The agent in this session is simulated.** Its edits are scripted (see [demo/script](../../demo/script)); no AI assistant wrote them. The sample project, the worktree, the test runs, the integrity checks, the commits, the independent-review step (also scripted) and the report are real. The report says so at the top.

| File | What it is |
| --- | --- |
| [report.html](report.html) | The self-contained HTML report. Download it and open it in a browser; GitHub shows its source rather than rendering it. |
| [report.md](report.md) | The same report in Markdown, readable on GitHub. |
| [report.share.json](report.share.json) | What `cbm report --share` writes for this session: the version you would attach to an issue. See [docs/sharing-reports.md](../../docs/sharing-reports.md). |
| [evidence/](evidence) | The command logs the report links to, from the synthetic sample project only. |

## Regenerate

```
npm run build
node examples/sample-report/generate.mjs
```

The script runs `cbm demo --fast` in a new temporary folder, rebuilds the report from the recorded session and deletes the folder. To keep the output stable it changes only these values:

- Timestamps are shifted so the session starts at 2026-01-01 06:30 UTC, and times are shown in UTC. Durations are unchanged.
- The session id becomes `20260101-063000-demo`, and the branch name ends in `-demo`.
- The temporary project folder becomes `<sample-project>` in the evidence logs.
- Evidence links point at `evidence/` next to the report instead of `../evidence/`.

Some values still differ from run to run and between machines, because they are measured or derived from them:

- Commit hashes, including the base commit (the commits carry the time they were made).
- The productive duration, the finish time, and the elapsed and productive times in `report.share.json`.
- Test durations in the evidence logs, and stack-trace lines that depend on the Node.js version.
- `runtime.os` and `runtime.node` in `report.share.json`.

Everything else, including every status, count and finding, comes out the same on each run.
