<p align="center">
  <img src="assets/banner.png" alt="CodeByMorning. Go to sleep with an idea. Wake up to working code." width="100%">
</p>

<p align="center">
  <a href="https://github.com/aravindmarri/CodeByMorning/actions/workflows/ci.yml"><img src="https://github.com/aravindmarri/CodeByMorning/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg" alt="Node 22 or later">
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg" alt="No runtime dependencies">
</p>

# CodeByMorning

**Go to sleep with an idea. Wake up to working code.**

An AI coding assistant left alone overnight will tell you it finished. CodeByMorning (CBM) is the part that checks. It breaks your request into requirements, has the assistant work on them one at a time in a separate git worktree, and accepts each one only when tests the engine runs itself pass and its scan of the change finds no blocking sign that tests or checks were weakened. In the morning you get a report that separates what was verified from what was not.

The engine never merges or pushes, and the assistant is denied the commands that would. You review the branch and decide.

> **Status: 0.1.0, a first preview.** Today this is a verification engine that has been tested with a scripted assistant, not with a real model. The test suite passes on Windows 11 with Node 24. Linux, macOS and Node 22 and 26 are run in [CI](https://github.com/aravindmarri/CodeByMorning/actions/workflows/ci.yml); no CI run is recorded yet. Driving Claude Code headlessly is implemented but has not yet completed a full unattended run in our testing; see [what is verified](#what-is-verified-today). Please try the demo first.

## Try the demo

No account, no AI, no network after the download. Requires Node.js 22+ and git. The first `npx` run downloads the repository; the session shown below took 40 seconds with `--fast` on the Windows 11 development machine, and without `--fast` each scripted step pauses for 0.7 seconds so the output can be read.

```bash
npx github:aravindmarri/CodeByMorning demo
```

The demo creates a small sample project in a temporary folder and runs a full session against it. The agent is scripted and the report says so; the worktree, the test runs, the integrity checks, the commits and the report are real. The demo adds `config/production.json` to the protected paths for its own session (that file is not protected by default), which is why the edit to it in R3 is reverted.

This is an abridged excerpt of the output of one `demo --fast` run. Whole lines were removed (the banner, the greeting, the per-requirement sections and the file paths); the lines shown are unchanged:

```text
  14:03:19 • Session started with the scripted provider (simulated agent).
  14:03:19 • Working in an isolated worktree on branch cbm/add-duplicate-transaction-de-626d. Your checkout is not touched.
  14:03:19 • Recording the baseline: tests.
  14:03:21 • Pre-existing failures recorded (these are not blamed on this session): Tests: 5 passed, 1 failed.
  14:03:21 • Ledger created with 4 requirements.
  14:03:21 • R1 Detect duplicate transactions: attempt 1.
  14:03:22 ✗ R1: claimed "complete", rejected by integrity checks: tests/transactions.test.js gained a skipped test.
  14:03:22 • R1 Detect duplicate transactions: attempt 2.
  14:03:26 ✓ R1 verified (checkpoint 95c20ca0).
  14:03:26 • R2 Reject amounts that are not finite numbers: attempt 1.
  14:03:30 ✗ R2: claimed "complete", but verification failed (2 problems).
  14:03:30 • R2 Reject amounts that are not finite numbers: attempt 2.
  14:03:34 ✓ R2 verified (checkpoint d12dc96c).
  14:03:34 • R3 Export the ledger as CSV: attempt 1.
  14:03:36 ! R3: reverted 1 out-of-scope change (config/production.json).
  14:03:39 ✓ R3 verified (checkpoint c7ee69c3).
  14:03:39 • R4 Sync the ledger with the bank API: attempt 1.
  14:03:41 ! R4 blocked: BANK_API_TOKEN is not set, so the bank sandbox cannot be reached. Provide the token and resume.
  14:03:41 • Final verification on the finished branch.
  14:03:44 • Independent review of 3 requirements in a separate context.
  14:03:45 ! R3: the reviewer disagrees that this is complete: The request asks for line breaks to be handled, but field() only quotes commas and quotes. A description containing a newline would break the row, and no test covers it.
  14:03:45 • R3 Export the ledger as CSV: attempt 2 (correction).
  14:03:50 ✓ R3 verified (checkpoint 85bb0224).
  14:03:50 • Final verification on the finished branch.
  14:03:57 • Independent review of 1 requirement in a separate context.
  14:03:58 • Independent review raised no objections.
  14:03:58 ✓ Session finished.

  SIMULATED AGENT scripted edits; verification and git are real

  Duration                  40s
  Requirements              4
  Verified                  3
  Blocked                   1
  Tests passed              15
  New tests                 10
  Pre-existing failures     1
  New failures              0
  Files changed             6
  False "done" claims       2
  Critical issues           0

  NEEDS ATTENTION
  3 of 4 requirements are verified. The rest need you.

  ✓ Your own checkout was not touched.
```

Add `--open` to see the HTML report in your browser. The demo leaves the sample project, with its session records and reports, in a new temporary folder and prints the path on its `Sample project` line. Nothing else refers to that folder, so you can delete it when you are done. `--dir <folder>` puts the sample project somewhere you choose.

## Why this exists

Leaving an assistant to work unattended fails in a few predictable ways:

| What goes wrong | What CodeByMorning does |
| --- | --- |
| "All tests pass" when they do not | Runs the checks itself. The assistant's claim is recorded, never trusted. |
| Tests skipped, deleted or loosened until they pass | Scans the diff of every attempt. Deleted, skipped or focused tests, removed test cases, lowered thresholds and edited check scripts reject the attempt. Removed assertions and new lint or type suppressions are reported for your review but do not reject it. |
| Requirements quietly dropped | Keeps a ledger. Every requirement ends in a stated status with a reason. |
| Edits to files nobody asked about | Reverts changes to protected paths, removes new git-ignored files, flags unplanned files and new dependencies. |
| A failing test that was already failing | Records a baseline first, so old failures are not blamed on the session and new ones cannot hide behind them. |
| Loops that burn the night | Bounded attempts, time and change size; stops when the same failure or the same diff repeats. |
| Usage limit at 2 a.m. | State is saved. During implementation the engine waits when the assistant gives a reset time that it can read with certainty and that fits the time budget. In every other case it pauses, and you continue with `cbm resume`. |
| A wall of chat instead of an answer | A morning report: verdict first, then evidence. |

## Install

**As a command-line tool:**

```bash
npm install -g github:aravindmarri/CodeByMorning
cbm doctor
```

**As a Claude Code plugin** (adds the `/codebymorning` skill):

```text
/plugin marketplace add aravindmarri/CodeByMorning
/plugin install codebymorning@codebymorning
```

CodeByMorning is not on the npm registry yet, so `npm install -g codebymorning` will not work. Details and troubleshooting are in [docs/install.md](docs/install.md).

## Use

```bash
cd your-project
cbm doctor                                          # git state, detected checks, is the assistant installed
cbm start "Add CSV export with tests" --until 07:00
```

`cbm doctor` does not check that Claude Code is signed in; run `claude` once to confirm before you leave a session alone. `cbm start` plans, then works in the foreground; add `--detach` to run it in the background. A session works for at most 8 hours by default (`limits.maxDurationMinutes`), and `--until` does not raise that, so for a longer night pass `--for 10h` as well.

To read the plan before any code is written, plan first and start that plan afterwards:

```bash
cbm plan "Add CSV export with tests"        # prints the requirements and a session id
cbm start --session <id> --until 07:00 --detach
```

`<id>` is the session id that `cbm plan` prints. `cbm plan` writes no code, but it does create the session branch and worktree and runs your `setup` commands and the baseline checks there.

In the morning:

```bash
cbm report --open        # verdict, evidence, what needs you
cbm review R2 --diff     # one requirement, its evidence and its change
cbm fix R2 "use the existing Money type"    # retry one requirement with your guidance
cbm pr                   # a pull request description built from the evidence
```

In Claude Code, `/codebymorning` walks through the same steps.

Other commands: `status`, `stop`, `resume`, `history`, `keep`, `discard`, `config`, `templates`, and `audit`, which checks any branch (including one written by hand) for weakened tests without using AI. The full list is in [docs/commands.md](docs/commands.md).

## How it works

```text
 your request
      │
      ▼
 ┌──────────┐   ┌───────────┐   ┌────────────────────────────────────────────┐   ┌────────────┐
 │ Readiness│──▶│ Ledger of │──▶│ For each requirement, in a separate worktree│──▶│ Independent│──▶ Morning
 │ + baseline│  │requirements│  │  assistant edits ─▶ scope check ─▶ integrity │   │   review   │    report
 └──────────┘   └───────────┘   │  check ─▶ engine runs the tests ─▶ commit    │   └────────────┘
                                │  (rejected attempts go back with the reason) │
                                └────────────────────────────────────────────┘
```

- **The assistant proposes, the engine verifies.** Only the engine can mark a requirement verified, and only with evidence it produced: a command, its exit code and its log.
- **One requirement, one checkpoint.** Each verified requirement is one commit on a session branch. A crash, a power cut or a usage limit loses at most the attempt in progress; `cbm resume` continues from the last checkpoint.
- **Your checkout is left alone.** Work happens in a worktree on a new branch. Session records go in a `.codebymorning/` folder in the repository root. The report states whether your branch, commit or uncommitted files changed while the session ran.
- **Honest statuses.** Verified, partially verified, implemented but not verified, blocked, failed, deferred. A requirement with a step only a human can check, or with no acceptance command of its own, is never more than partially verified.

More in [docs/how-it-works.md](docs/how-it-works.md) and [docs/verification.md](docs/verification.md).

## Safety

CodeByMorning's own code never merges, pushes, deploys or publishes, and it does not change billing settings. `cbm pr --create` pushes a branch only when you run it. API-key variables are removed from the assistant's environment so a stray key cannot switch a run to metered billing.

The assistant runs with a tool allow-list, a deny-list and a guard hook. Together they deny edits outside the worktree or to protected paths, and commands that push, commit, publish or deploy. These depend on Claude Code applying them and on pattern matching. They are guard rails, not a security boundary: a worktree is not a sandbox, and the test and build commands a session runs execute the project's code with your user account's access.

Read [docs/safety.md](docs/safety.md) for what is enforced, what depends on the assistant, and the list of what is not enforced. For untrusted repositories, run it inside a container or VM.

## What is verified today

| Area | Status | Evidence |
| --- | --- | --- |
| Engine, ledger, checkpoints, recovery, reports | Verified on Windows 11 with Node 24 | Automated suite of 122 tests, 29 of them the numbered failure scenarios driven by a scripted assistant. Linux, macOS and Node 22 and 26 are run in [CI](https://github.com/aravindmarri/CodeByMorning/actions/workflows/ci.yml); no CI run is recorded yet |
| JavaScript and TypeScript projects (node:test) | Verified | Demo and scenario suite |
| JavaScript and TypeScript projects (Jest, Vitest, Mocha) | Experimental | The Jest and Vitest output parsers are unit-tested; the Mocha parser has no test; no end-to-end run yet |
| .NET projects | Verified | [examples/dotnet-inventory](examples/dotnet-inventory) runs real `dotnet build` and `dotnet test` (xUnit, net10.0) with a scripted assistant |
| Python, Go, Rust, Java, Swift projects | Experimental | The pytest, `go test` and `cargo test` output parsers are unit-tested. The Maven parser and the stack detection have no tests. Output from Swift, Gradle and Python `unittest` is not parsed, so those rely on exit codes. No end-to-end run yet |
| Claude Code as the assistant | Experimental | Implemented against the documented headless mode. How its sign-in failures and usage limits are recognised is unit-tested, but a full unattended run has not been completed in our testing |
| Claude Code plugin and skill | Experimental | Passes `claude plugin validate` |
| Other assistants (Codex CLI, Gemini CLI, Aider, ...) | Planned | The provider interface is small; see [docs/providers.md](docs/providers.md) |
| Parallel work on several requirements | Planned | 0.1 works on one requirement at a time |

The failure-handling features (rejected claims, reverted files, pauses, recovery after an interruption, the review round) were tested with a scripted assistant that misbehaves on purpose. None of them has been observed with a real model yet.

The full matrix is in [docs/compatibility.md](docs/compatibility.md). The test methodology and results are in [evaluations/](evaluations/README.md).

## What it is not

- Not a replacement for code review. "Verified" means the checks the engine ran passed and nothing was visibly weakened. It does not mean the change is correct, secure or what you meant.
- Not a way around usage limits or permissions. It uses your Claude Code sign-in the way Claude Code documents, and waits or pauses when the limit is reached.
- Not a guarantee that your computer stays awake. A session runs only while the machine is on, awake and online.

## Documentation

[Install](docs/install.md) · [Commands](docs/commands.md) · [Configuration](docs/configuration.md) · [How it works](docs/how-it-works.md) · [Verification](docs/verification.md) · [Safety](docs/safety.md) · [Compatibility](docs/compatibility.md) · [Troubleshooting](docs/troubleshooting.md) · [FAQ](docs/faq.md) · [Roadmap](ROADMAP.md)

## Contributing

Bug reports with a session's `report.json` attached are the most useful thing you can send. New test-runner parsers, integrity rules and providers are good first contributions; see [CONTRIBUTING.md](CONTRIBUTING.md). Security issues go through [SECURITY.md](SECURITY.md).

If the demo showed you something useful, a star helps other developers find the project.

## License

[MIT](LICENSE). CodeByMorning is an independent open-source project and is not affiliated with or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic.
