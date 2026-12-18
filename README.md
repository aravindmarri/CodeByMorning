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

An AI coding assistant left alone overnight will tell you it finished. CodeByMorning (CBM) is the part that checks. It breaks your request into requirements, has the assistant work on them one at a time in a separate git worktree, and accepts each one only when tests the engine runs itself pass and nothing was weakened to get there. In the morning you get a report that separates what was verified from what was not.

It does not merge, push or deploy. You review the branch and decide.

> **Status: 0.1.0, a first preview.** The engine, the checks, the reports and the demo are tested on Windows, Linux and macOS. Driving Claude Code headlessly is implemented but has not yet completed a full unattended run in our testing; see [what is verified](#what-is-verified-today). Please try the demo first.

## Try it in 60 seconds

No account, no AI, no network after the download. Requires Node.js 22+ and git.

```bash
npx github:aravindmarri/CodeByMorning demo
```

The demo creates a small sample project in a temporary folder and runs a full session against it. The agent is scripted and the report says so; the worktree, the test runs, the integrity checks, the commits and the report are real. This is its output, unedited apart from timestamps:

```text
  • Recording the baseline: tests.
  • Pre-existing failures recorded (these are not blamed on this session): Tests: 5 passed, 1 failed.
  • Ledger created with 4 requirements.
  • R1 Detect duplicate transactions: attempt 1.
  ✗ R1: claimed "complete", rejected by integrity checks: tests/transactions.test.js gained a skipped test.
  • R1 Detect duplicate transactions: attempt 2.
  ✓ R1 verified (checkpoint 5d2b145b).
  • R2 Reject amounts that are not finite numbers: attempt 1.
  ✗ R2: claimed "complete", but verification failed (2 problems).
  • R2 Reject amounts that are not finite numbers: attempt 2.
  ✓ R2 verified (checkpoint 01b03863).
  • R3 Export the ledger as CSV: attempt 1.
  ! R3: reverted 1 out-of-scope change (config/production.json).
  ✓ R3 verified (checkpoint c8481191).
  ! R4 blocked: BANK_API_TOKEN is not set, so the bank sandbox cannot be reached.
  • Independent review of 3 requirements in a separate context.
  ! R3: the reviewer disagrees that this is complete: The request asks for line breaks to be handled, ...
  • R3 Export the ledger as CSV: attempt 2 (correction).
  ✓ R3 verified (checkpoint f22a4edc).

  Requirements              4
  Verified                  3
  Blocked                   1
  Tests passed              15
  New tests                 10
  Pre-existing failures     1
  New failures              0
  False "done" claims       2

  NEEDS ATTENTION
  3 of 4 requirements are verified. The rest need you.

  ✓ Your own checkout was not touched.
```

Add `--open` to see the HTML report in your browser.

## Why this exists

Leaving an assistant to work unattended fails in a few predictable ways:

| What goes wrong | What CodeByMorning does |
| --- | --- |
| "All tests pass" when they do not | Runs the checks itself. The assistant's claim is recorded, never trusted. |
| Tests skipped, deleted or loosened until they pass | Scans every attempt for skipped tests, removed assertions, lowered thresholds and suppressed checks, and rejects the attempt. |
| Requirements quietly dropped | Keeps a ledger. Every requirement ends in a stated status with a reason. |
| Edits to files nobody asked about | Reverts changes to protected paths, flags unplanned files and new dependencies. |
| A failing test that was already failing | Records a baseline first, so old failures are not blamed on the session and new ones cannot hide behind them. |
| Loops that burn the night | Bounded attempts, time and change size; stops when the same failure or the same diff repeats. |
| Usage limit at 2 a.m. | Pauses with state saved, waits for the reset if there is time, otherwise resumes with one command. |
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
cbm doctor                                  # is this project ready to be left alone?
cbm plan "Add CSV export with tests"        # see the requirements before any code changes
cbm start --session <id> --until 07:00 --detach
```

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
- **Your checkout is left alone.** Work happens in a worktree on a new branch. The report states whether your working tree changed while the session ran.
- **Honest statuses.** Verified, partially verified, blocked, failed, deferred. A requirement with a step only a human can check is never more than partially verified.

More in [docs/how-it-works.md](docs/how-it-works.md) and [docs/verification.md](docs/verification.md).

## Safety

A session never merges, pushes, deploys, publishes or touches your billing settings. API-key variables are removed from the assistant's environment so a stray key cannot switch a run to metered billing. The assistant runs with a tool allow-list and a guard that denies edits outside the worktree and a list of dangerous commands.

A worktree is not a sandbox, and the guard is a guard rail, not a security boundary: running a project's tests runs the project's code. Read [docs/safety.md](docs/safety.md) for what is enforced, what depends on the assistant, and what CodeByMorning cannot protect you from. For untrusted repositories, run it inside a container or VM.

## What is verified today

| Area | Status | Evidence |
| --- | --- | --- |
| Engine, ledger, checkpoints, recovery, reports | Verified | Automated suite including 20 failure scenarios, on Windows, Linux and macOS with Node 22 and 24 |
| JavaScript and TypeScript projects | Verified | Demo and scenario suite (node:test); parsers for Jest, Vitest and Mocha are unit-tested |
| .NET projects | Verified | [examples/dotnet-inventory](examples/dotnet-inventory) runs real `dotnet build` and `dotnet test` (xUnit) |
| Python, Go, Rust, Java, Swift projects | Experimental | Detection and test-output parsing are unit-tested; no end-to-end run yet |
| Claude Code as the assistant | Experimental | Implemented against the documented headless mode; sign-in failures and usage limits are handled and tested, but a full unattended run has not been completed in our testing |
| Claude Code plugin and skill | Experimental | Passes `claude plugin validate` |
| Other assistants (Codex CLI, Gemini CLI, Aider, ...) | Planned | The provider interface is small; see [docs/providers.md](docs/providers.md) |
| Parallel work on several requirements | Planned | 0.1 works on one requirement at a time |

The full matrix is in [docs/compatibility.md](docs/compatibility.md). The test methodology and results are in [evaluations/](evaluations/README.md).

## What it is not

- Not a replacement for code review. "Verified" means the checks the engine ran passed and nothing was visibly weakened. It does not mean the change is correct, secure or what you meant.
- Not a way around usage limits or permissions. It uses your Claude Code sign-in the way Claude Code documents, and waits when the limit is reached.
- Not a guarantee that your computer stays awake. A session runs only while the machine is on, awake and online.

## Documentation

[Install](docs/install.md) · [Commands](docs/commands.md) · [Configuration](docs/configuration.md) · [How it works](docs/how-it-works.md) · [Verification](docs/verification.md) · [Safety](docs/safety.md) · [Compatibility](docs/compatibility.md) · [Troubleshooting](docs/troubleshooting.md) · [FAQ](docs/faq.md) · [Roadmap](ROADMAP.md)

## Contributing

Bug reports with a session's `report.json` attached are the most useful thing you can send. New test-runner parsers, integrity rules and providers are good first contributions; see [CONTRIBUTING.md](CONTRIBUTING.md). Security issues go through [SECURITY.md](SECURITY.md).

If the demo showed you something useful, a star helps other developers find the project.

## License

[MIT](LICENSE). CodeByMorning is an independent open-source project and is not affiliated with or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic.
