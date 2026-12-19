# Contributing

Thanks for looking. CodeByMorning is small on purpose, and the bar for a change is the same one the tool applies to an agent: show the evidence.

## Set up

```bash
git clone https://github.com/aravindmarri/CodeByMorning.git
cd CodeByMorning
npm ci
npm run build
npm test
node bin/cbm.js demo
```

Node 22 or later and git are required. There are no runtime dependencies, and a pull request that adds one needs a strong reason.

## Layout

```text
src/core        the engine: ledger, checks, integrity, scope, git, sessions
src/providers   assistants (Claude Code, the simulated agent)
src/report      terminal, Markdown, HTML, JSON and pull request output
src/cli         command line and the guard hook
tests           unit tests and the numbered failure scenarios
demo, examples  sample projects with scripted agents
skills          the Claude Code skill
dist            compiled output, committed so installs need no build step
```

## Making a change

1. Open an issue first for anything larger than a fix, so the direction is agreed before you write it.
2. Add or update a test. A new integrity rule needs a diff that triggers it and a similar diff that does not. A new failure behaviour needs a scenario in `tests/scenarios-*.test.ts`.
3. Run `npm run format` and `npm test`. `npm test` runs `npm run build` first. Commit the updated `dist/`; CI fails if it does not match the sources.
4. Update the docs when behaviour changes, and [docs/compatibility.md](docs/compatibility.md) when support changes. Do not mark something Verified without a test or a recorded run behind it.
5. Keep the pull request to one subject.

## Ground rules for the code

- The engine does not trust the assistant. Anything a provider returns is validated before it is used.
- Only the engine sets `verified`.
- Numbers in reports come from recorded state. Nothing is estimated.
- User-facing text is plain: say what happened and what to do next.
- Nothing merges, pushes or deploys without an explicit command from the user.

## Good first contributions

- A test-output parser for a runner that is not recognised yet (`src/core/checks.ts`).
- A skip or suppression marker for a language the integrity scan misses (`src/core/integrity.ts`).
- An end-to-end example for a stack marked Experimental.
- A provider for another assistant; see [docs/providers.md](docs/providers.md).

## Reporting bugs

Use the bug report form. The output of `cbm doctor` and the file written by `cbm report --share` usually make the difference between a fix and a guess. The share file leaves out your request, file names, code and local paths; read it before attaching it, and do not attach `report.json` from a private repository. See [docs/sharing-reports.md](docs/sharing-reports.md).

## Conduct and licence

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Contributions are licensed under the [MIT License](LICENSE).
