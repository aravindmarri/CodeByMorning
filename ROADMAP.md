# Roadmap

This is a list of intentions, not promises. Nothing here is implemented unless [docs/compatibility.md](docs/compatibility.md) says so.

## 0.1 (this release)

- Requirement ledger, bounded engine, baseline-aware verification, integrity and scope checks, checkpoints and recovery.
- Morning report in five formats.
- Claude Code provider (experimental) and a simulated agent for the demo, examples and tests.
- Claude Code plugin with the `/codebymorning` skill.

## Next

1. **Recorded end-to-end runs with Claude Code**, on several real repositories, published in `evaluations/` with their reports. This is what moves the provider from Experimental to Verified.
2. **Readiness check for sign-in.** `cbm doctor` currently confirms the assistant is installed; it should also confirm it can answer.
3. **npm registry package**, so installation is `npm install -g codebymorning`.
4. **End-to-end examples for Python and Go.**
5. **Coverage-aware verification.** Compare coverage of changed lines with the baseline where the project already measures coverage.

## Later

- More providers. Codex CLI and Gemini CLI first, then others on request.
- Parallel requirements in separate worktrees, merged in dependency order, where the ledger shows they are independent.
- A container mode that runs the assistant and the checks inside a dev container.
- A weekly summary across sessions built from `cbm history`.
- A GitHub Action that runs `cbm audit` on pull requests.

## Not planned

- Automatic merging, pushing or deploying.
- Telemetry.
- Anything that works around an assistant's usage limits or permission system.

## Good first issues

- Add a test-output parser for a runner not yet recognised (Swift's `swift test`, Gradle, Python `unittest`, PHPUnit, RSpec, `dotnet test` with NUnit output).
- Add unit tests for the Mocha and Maven parsers and for stack detection (`src/core/detect.ts`), which have none.
- Add skip-marker patterns for Kotlin, PHP and Ruby to the integrity scan.
- Add a Python example under `examples/` with a scripted session, in the style of `examples/dotnet-inventory`.
- `cbm report --format html --out <file>` to write the report somewhere specific.
- Document a dev container set-up in `docs/`.

Suggestions are welcome in the issue tracker.
