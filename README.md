<p align="center">
  <img src="assets/banner.png" alt="CodeByMorning" width="100%">
</p>

<p align="center">
  <a href="https://github.com/aravindmarri/CodeByMorning/actions/workflows/ci.yml"><img src="https://github.com/aravindmarri/CodeByMorning/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg" alt="Node 22 or later">
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg" alt="No runtime dependencies">
</p>

# CodeByMorning

**Go to sleep with an idea. Wake up to verified code.**

CodeByMorning checks every "done" your AI coding agent claims by running the tests and scanning the change itself, so the morning report shows what was verified, not just what was claimed.

```bash
npx github:aravindmarri/CodeByMorning demo
```

<p>
<a href="#1-watch-it-catch-a-false-done-on-a-sample-project">Demo</a> ·
<a href="examples/sample-report/">Sample report</a> ·
<a href="#install">Install</a> ·
<a href="docs/audit.md">Audit</a> ·
<a href="#documentation">Docs</a> ·
<a href="docs/compatibility.md">Platforms</a> ·
<a href="docs/providers.md">Claude Code</a> ·
<a href="#safety">Safety and privacy</a> ·
<a href="#contributing">Contributing</a>
</p>

## What did your coding agent actually finish?

CodeByMorning accepts a requirement only when tests it runs itself pass and a scan of the change finds no skipped, deleted or weakened tests, and its morning report keeps what was verified apart from what was only claimed.

It does two things. It runs an AI coding assistant (Claude Code today) on your request in a separate git worktree, one requirement at a time, and checks every "done" before it counts. And `cbm audit` checks any branch, including one you or a colleague wrote, for the shortcuts that make work look finished. The audit needs no AI.

> **Status: 0.1.0 preview.** The verification engine is tested end to end with a scripted assistant that misbehaves on purpose. One real Claude Code session has been recorded: the result passed every outside check, but CodeByMorning verified none of its three requirements fully (all three were partially verified). Treat the Claude Code integration as experimental until more real runs are recorded. See [what is verified today](#what-is-verified-today).

## Two ways to try it in a minute

Neither needs an AI account. You need **Node.js 22 or later** and **git**.

### 1. Watch it catch a false "done" on a sample project

```bash
npx github:aravindmarri/CodeByMorning demo
```

The demo copies a small sample project into a temporary folder and runs a whole session on it. The assistant is scripted, and every screen says so; the worktree, the test runs, the integrity checks, the commits and the report are real. In the current version the scripted assistant claims "complete" twice when the work is not: once after skipping a test, once with failing tests. Both claims are rejected. The session ends with 3 of 4 requirements verified, 1 blocked because it needs a token the demo does not have, 0 new test failures, and 1 failure that was already there before the session and is not blamed on it.

<p align="center">
  <img src="assets/demo.svg" width="100%" alt="Terminal recording of cbm demo --fast with a scripted assistant. Headline: 2 false claims caught, 3 of 4 requirements verified, 1 blocked. The assistant claims requirement R1 is complete after skipping a test, and the integrity check rejects the claim: tests/transactions.test.js gained a skipped test. R2 is claimed complete with failing tests and rejected after the engine runs them. An out-of-scope edit to config/production.json is reverted, R4 is reported blocked because BANK_API_TOKEN is not set, and the independent reviewer sends R3 back for a missed case. Summary: 4 requirements, 3 verified, 1 blocked, 0 new failures, 2 false done claims. Verdict: NEEDS ATTENTION.">
</p>
<p align="center"><sub>Scripted assistant. Real checks, real git. Every terminal line is unedited output from a real run; timing compressed.
Still image: <a href="assets/demo-final.png">demo-final.png</a>. Re-record with <code>node examples/record-demo.mjs</code>.</sub></p>
<p align="center"><sub>Built by <a href="#about-aravind">Aravind Marri</a></sub></p>

<details>
<summary>The session log from that run</summary>

```text
  14:53:18 • Session started with the scripted provider (simulated agent).
  14:53:19 • Working in an isolated worktree on branch cbm/add-duplicate-transaction-de-44ef. Your checkout is not touched.
  14:53:19 • Recording the baseline: tests.
  14:53:22 • Pre-existing failures recorded (these are not blamed on this session): Tests: 5 passed, 1 failed.
  14:53:22 • Ledger created with 4 requirements.
  14:53:22 • R1 Detect duplicate transactions: attempt 1.
  14:53:24 ✗ R1: claimed "complete", rejected by integrity checks: tests/transactions.test.js gained a skipped test.
  14:53:24 • R1 Detect duplicate transactions: attempt 2.
  14:53:33 ✓ R1 verified (checkpoint 2117a00b).
  14:53:33 • R2 Reject amounts that are not finite numbers: attempt 1.
  14:53:39 ✗ R2: claimed "complete", but verification failed (2 problems).
  14:53:39 • R2 Reject amounts that are not finite numbers: attempt 2.
  14:53:47 ✓ R2 verified (checkpoint 5eee11a1).
  14:53:47 • R3 Export the ledger as CSV: attempt 1.
  14:53:50 ! R3: reverted 1 out-of-scope change (config/production.json).
  14:53:58 ✓ R3 verified (checkpoint 2f002b5b).
  14:53:58 • R4 Sync the ledger with the bank API: attempt 1.
  14:54:00 ! R4 blocked: BANK_API_TOKEN is not set, so the bank sandbox cannot be reached. Provide the token and resume.
  14:54:02 • Final verification on the finished branch.
  14:54:09 • Independent review of 3 requirements in a separate context.
  14:54:10 ! R3: the reviewer disagrees that this is complete: The request asks for line breaks to be handled, but field() only quotes commas and quotes. A description containing a newline would break the row, and no test covers it.
  14:54:10 • R3 Export the ledger as CSV: attempt 2 (correction).
  14:54:26 ✓ R3 verified (checkpoint f63c2e07).
  14:54:26 • Final verification on the finished branch.
  14:54:38 • Independent review of 1 requirement in a separate context.
  14:54:40 • Independent review raised no objections.
  14:54:40 ✓ Session finished.

  SIMULATED AGENT scripted edits; verification and git are real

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

Whole lines were removed (the banner, greeting, duration, the per-requirement lists, next steps and file paths); the lines shown are unchanged. The demo protects `config/production.json` for its own session, which is why the edit to it is reverted; that file is not protected by default.

</details>

`--fast` skips the pauses that make the output readable as it scrolls; with it the session took 32 seconds on a Windows 11 development machine. Add `--open` to see the HTML report, or look at a [sample morning report](examples/sample-report/) from the same demo without installing anything. The demo leaves its sample project in the temporary folder printed on its `Sample project` line; delete it when you are done.

### 2. Check a branch someone already wrote

`cbm audit` scans the commits on a branch for skipped or deleted tests, fewer test cases, lowered coverage thresholds, a changed `test` script, likely secrets, edits to protected files and new dependencies. No AI, no session, no account.

```bash
git fetch origin
npx github:aravindmarri/CodeByMorning audit --base origin/main
```

On a branch whose only change turned `test('adds', ...)` into `test.skip('adds', ...)`:

```text
  ✗ [high] test-skipped a.test.js gained a skipped test.
      test.skip('adds', () => { assert.equal(1 + 1, 2); });
```

It exits with status 1 when it finds something blocking, so it works as a script or CI step, and `--json` gives machine-readable output. Only committed changes are scanned; uncommitted edits are listed and left out. Fetch the base first: a stale `origin/main` makes other people's commits look like yours. A clean audit means none of the known patterns were found, not that the change is correct. Details and a CI example: [docs/audit.md](docs/audit.md).

## Your first real session

You need [Claude Code](https://claude.com/claude-code) installed and signed in with your Claude subscription. CodeByMorning uses that sign-in the way Claude Code documents for headless use; it removes API-key variables from the assistant's environment so a stray key cannot switch the run to metered billing.

```bash
cd your-project
cbm doctor
cbm start "Add CSV export for expenses, with tests" --for 1h
```

`cbm doctor` checks git, the detected stack, the checks a session will run, and whether Claude Code is installed and signed in (from `claude auth status`, without showing account details). `cbm start` refuses to begin when Claude Code is signed out. A passing doctor cannot prove you have usage left or that the run will finish; see [install](docs/install.md#what-a-passing-check-does-not-prove).

Start with a short, bounded run like the one above on a project you trust, and read its report before leaving one alone overnight. While it runs, or afterwards:

```bash
cbm status               # where it is
cbm stop                 # stop after the current step; progress is kept
cbm resume               # continue from the last checkpoint
cbm report --open        # verdict first, then the evidence
cbm review R2 --diff     # one requirement: its evidence and its change
cbm pr                   # a pull request description built from the evidence
```

For an overnight run, `cbm start "..." --until 07:00 --for 10h --detach`. A session works for at most 8 hours unless `--for` says otherwise, and it runs only while the machine is on, awake and online. To read the plan before any code is written, run `cbm plan "..."` first and then `cbm start --session <id>` with the id it prints. In Claude Code, the plugin's `/codebymorning:codebymorning` skill walks through the same steps.

**What runs where.** The engine, the worktree, the checks, the integrity scans and the reports all run on your machine. The assistant's prompts and the files it reads go to the model provider through Claude Code, exactly as when you use Claude Code yourself. Your project's test and build commands run with your user account's access, so only run sessions on code you trust; for an untrusted repository, use a container or VM.

## Install

As a command-line tool (provides `cbm` and `codebymorning`):

```bash
npm install -g github:aravindmarri/CodeByMorning
```

As a Claude Code plugin:

```text
/plugin marketplace add aravindmarri/CodeByMorning
/plugin install codebymorning@codebymorning
```

CodeByMorning is not on the npm registry yet, so `npm install -g codebymorning` does not work. Each release on GitHub has a tarball with a checksum file, installable with `npm install -g ./codebymorning-<version>.tgz`. More in [docs/install.md](docs/install.md) and [docs/releasing.md](docs/releasing.md).

## How it works

```text
 your request
      │
      ▼
 ┌───────────┐   ┌────────────┐   ┌──────────────────────────────────────────────┐   ┌─────────────┐
 │ Readiness │──▶│ Ledger of  │──▶│ For each requirement, in a separate worktree │──▶│ Independent │──▶ Morning
 │ + baseline│   │requirements│   │  assistant edits ─▶ scope check ─▶ integrity │   │   review    │    report
 └───────────┘   └────────────┘   │  check ─▶ engine runs the tests ─▶ commit    │   └─────────────┘
                                  │  (rejected attempts go back with the reason) │
                                  └──────────────────────────────────────────────┘
```

- **The assistant proposes, the engine verifies.** Only the engine marks a requirement verified, and only with evidence it produced: a command, its exit code and its log. If the evidence is incomplete, the requirement is not verified.
- **A baseline first.** Tests that already failed before the session are recorded, so they are not blamed on it and new failures cannot hide behind them.
- **One requirement, one checkpoint.** Each verified requirement is one commit on a session branch. A crash or a usage limit loses at most the attempt in progress; `cbm resume` continues from the last checkpoint.
- **Your checkout is left alone.** Work happens on a new branch in a worktree. The engine never merges or pushes, and the assistant is denied the commands that would. You review the branch and decide.
- **Honest statuses.** Verified, partially verified, implemented but not verified, blocked, failed, deferred, each with a reason.

| What goes wrong when an assistant works alone | What CodeByMorning does |
| --- | --- |
| "All tests pass" when they do not | Runs the checks itself. The claim is recorded, never trusted. |
| Tests skipped, deleted or loosened until they pass | Scans every attempt's diff. Deleted, skipped or focused tests, removed test cases, lowered thresholds and edited check scripts reject the attempt. |
| Requirements quietly dropped | Every requirement ends in a stated status with a reason. |
| Edits to files nobody asked about | Reverts changes to protected paths and flags unplanned files and new dependencies. |
| Loops that burn the night | Bounded attempts, time and change size; stops when the same failure or diff repeats. |
| A usage limit at 2 a.m. | State is saved; the session waits for a reset it can read with certainty, otherwise pauses for `cbm resume`. |

More in [docs/how-it-works.md](docs/how-it-works.md) and [docs/verification.md](docs/verification.md).

## Safety

CodeByMorning never merges, pushes, deploys or publishes on its own, and does not touch billing settings; `cbm pr --create` pushes a branch only when you run it. The assistant runs with a tool allow-list, a guard hook and protected paths. These are guard rails, not a sandbox: a worktree is not a security boundary, and the checks a session runs execute your project's code. [docs/safety.md](docs/safety.md) lists what is enforced and what is not.

## What is verified today

| Area | Status | Evidence |
| --- | --- | --- |
| Engine, ledger, checkpoints, recovery, reports | Verified with a scripted assistant | Automated suite with 29 numbered failure scenarios. On 2026-12-18 [CI run 50399884057](https://github.com/aravindmarri/CodeByMorning/actions/runs/50399884057) passed on Ubuntu, Windows and macOS with Node 22, 24 and 26 for commit `f5d912a`. Later commits are checked locally until their own CI run is recorded |
| `cbm audit` | Verified | Clean and weakened branches, uncommitted edits and missing bases are covered by automated tests |
| JavaScript and TypeScript (node:test) | Verified | Demo and scenario suite |
| JavaScript and TypeScript (Jest, Vitest, Mocha) | Experimental | Jest and Vitest output parsers are unit-tested; no end-to-end run yet |
| .NET | Verified with a scripted assistant | [examples/dotnet-inventory](examples/dotnet-inventory) runs real `dotnet build` and `dotnet test` (xUnit, net10.0), also in CI |
| Python, Go, Rust, Java, Swift | Experimental | pytest, `go test` and `cargo test` output parsers are unit-tested; no end-to-end run yet |
| Claude Code as the assistant | Experimental, one real run | On 2026-12-18 one real session (Claude Code 2.1.332, commit `f5d912a`) fixed CSV escaping in a small project in 3 minutes. The trial accepted the result: the hidden acceptance test went from 1 of 5 to 5 of 5, all 13 project tests pass, and the original checkout was unchanged. CodeByMorning itself marked 0 of 3 requirements verified and 3 partially verified, because the plan gave each one a step only a person could confirm. Evidence: [evaluations/live-trials/2026-12-18](evaluations/live-trials/2026-12-18/README.md). Sign-in, error and usage-limit handling are also unit-tested against a fake CLI |
| Claude Code plugin | Experimental | Passes `claude plugin validate`; installed from the GitHub marketplace source into a clean configuration |
| Other assistants | Planned | See [docs/providers.md](docs/providers.md) |

Rejected claims, reverted files, pauses, recovery and review rounds were exercised with the scripted assistant. The one real run had none of these: the model's claims all held, and the independent review approved each requirement. A trial that is *accepted* means its outside checks passed; it does not mean CodeByMorning marked the requirements *verified*, and the two are always reported separately. The full matrix is in [docs/compatibility.md](docs/compatibility.md); method and results in [evaluations/](evaluations/README.md).

## What it is not

- Not a replacement for code review. "Verified" means the checks the engine ran passed and nothing was visibly weakened, not that the change is correct, secure or what you meant.
- Not a way around usage limits or permissions. It waits or pauses when a limit is reached.
- Not a guarantee your computer stays awake.

## Documentation

[Install](docs/install.md) · [Commands](docs/commands.md) · [Audit](docs/audit.md) · [Configuration](docs/configuration.md) · [How it works](docs/how-it-works.md) · [Verification](docs/verification.md) · [Safety](docs/safety.md) · [Sharing reports](docs/sharing-reports.md) · [Compatibility](docs/compatibility.md) · [Troubleshooting](docs/troubleshooting.md) · [FAQ](docs/faq.md) · [Roadmap](ROADMAP.md)

## Contributing

The most useful report is a case the tool got wrong: a weakened test it missed, or a finding that was not one. Attach the output of `cbm report --share` (it leaves out your request, file names, code and local paths; see [sharing reports](docs/sharing-reports.md)) rather than `report.json`. New test-runner parsers and integrity rules are good first contributions; see [CONTRIBUTING.md](CONTRIBUTING.md). Security issues go through [SECURITY.md](SECURITY.md).

## About Aravind

<img src="assets/branding/aravind-marri-logo.svg" width="56" height="56" align="left" alt="Aravind Marri logo">

Hi, I'm **Aravind Marri**, a software engineer working on .NET, AI engineering and developer productivity.

I built CodeByMorning because I wanted to wake up to something more useful than an AI assistant saying "Done." I wanted to know what changed, what actually passed, what failed, and what still needed my attention. CodeByMorning is my attempt to make overnight AI-assisted development something you can review with confidence every morning.

[GitHub](https://github.com/aravindmarri) · [Technical blog](https://blogs.aravindmarri.com)

If CodeByMorning catches something for you, or misses something it should have caught, I would like to hear about it. Issues, ideas and pull requests are welcome.

<br clear="left">

## License

[MIT](LICENSE). CodeByMorning is an independent open-source project and is not affiliated with or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic.
