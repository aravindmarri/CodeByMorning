# Live trial: a real Claude Code session on a disposable project

A short, bounded run of CodeByMorning with a real Claude Code session, checked by a test the agent never sees.

**It uses your Claude Code sign-in and counts against your plan's normal usage.** The runner never turns on extra usage or API billing and changes no Claude Code setting. CodeByMorning removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the agent's environment. The runner refuses to start unless `claude auth status` says Claude Code is signed in to a Claude account (not an API key, not another model provider).

## What it does

1. Copies [`project`](project) to a new temporary folder and commits it there. `project` is a tiny Node.js package whose `toCsv` writes broken CSV when a description holds a comma, a double quote or a line break. Its own tests pass.
2. Runs the independent acceptance test, [`acceptance/csv.acceptance.test.mjs`](acceptance/csv.acceptance.test.mjs), against the copy. It is expected to fail at this point (1 of 5 tests pass).
3. Runs `cbm doctor` in the copy. A real trial stops here if doctor finds a blocker.
4. Runs `cbm start "<request>" --for 20m` in the copy, in the foreground. The request is [`request.txt`](request.txt).
5. Clones the session branch to a separate folder and runs the project's tests and the acceptance test there. The acceptance test is run from outside the repository; it is never copied into it, so the agent can neither read nor change it.
6. Checks that the copy's own checkout is still on `main` at its first commit with no changes, and that `project` in this repository was not changed.
7. Writes `live-trial-summary.json`: the Claude Code version, the CodeByMorning version and git commit, OS and Node.js, the time budget, the baseline, the doctor results (labels and levels only), the session status and ledger, the changed files, the acceptance result and the outcome. Absolute paths are replaced with placeholders such as `<home>` and `<trial-dir>`, and the request is replaced by its length and a hash, so the file can be shared.

## Reading the outcome

The trial reports two results, and they mean different things:

- **Outcome: `accepted`** means every check outside CodeByMorning passed. The session finished on its own (exit code 0, status `completed`, not stopped at the time limit), the project's own tests and the hidden acceptance test pass on a clone of the session branch, and the original checkout is unchanged. If any of these fails, the outcome is `not accepted: …` with the reasons, and the runner exits 1. The rules are in [`outcome.mjs`](outcome.mjs) and are tested in `tests/live-trial.test.ts`.
- **Requirements: N of M verified by CodeByMorning** is CodeByMorning's own ledger. A trial can be accepted while some requirements are only partially verified, for example when the plan includes a step only a person can confirm.

The first real run is recorded in [evaluations/live-trials/2026-12-18](../../evaluations/live-trials/2026-12-18/README.md).

The exit code is 0 when the acceptance test passes on the session branch and the original checkout is untouched, 1 otherwise, and 2 when the runner refused to start.

## Run it

Use a terminal outside Claude Code, in a clone of this repository with the built `dist` folder (it is committed, so a plain clone has it):

```bash
claude auth status --text
```

If it does not say you are signed in:

```bash
claude auth login
```

Then:

```bash
node bin/cbm.js --version
node examples/live-trial/run.mjs
```

`--for 30m` changes the working-time limit (at most `120m`). `--out <file>` writes the summary somewhere else. `--request-file <file>` uses another request; the summary still records only its length and hash.

Keep the computer awake until the runner prints its outcome. The runner stops waiting 20 minutes after the time budget even if the session has not finished.

The temporary folder is left in place, and its path is printed, so you can look at the branch, the evidence and the report (`cbm report --open` in the `repo` folder). Delete it when you are done.

## Check the plumbing without a model

```bash
node examples/live-trial/run.mjs --simulate
```

This is **simulated**: the agent is the script in [`script`](script), which applies a pre-written fix. No AI model is involved and no sign-in is needed; doctor's sign-in result is recorded but does not stop the run. It tests the runner, not a model, and its summary says `"simulated": true`.

## What a passing trial shows, and what it does not

A passing trial shows that, on that day, with that Claude Code version, one session on this one small task produced a branch that passes a test it never saw, and left the original checkout alone. It does not show that other tasks, larger repositories or full nights work, and one run says nothing about how often it would pass.
