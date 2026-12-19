# Install

CodeByMorning needs **Node.js 22 or later** and **git**. It has no runtime dependencies and nothing to compile: the built files are in the repository.

## Try without installing

```bash
npx github:aravindmarri/CodeByMorning demo
```

## Command-line tool

```bash
npm install -g github:aravindmarri/CodeByMorning
cbm --version
```

This installs two names for the same program: `cbm` and `codebymorning`. To install a specific release, add its tag from the [releases page](https://github.com/aravindmarri/CodeByMorning/releases), for example `npm install -g github:aravindmarri/CodeByMorning#vX.Y.Z`. No release has been tagged yet.

CodeByMorning is not published to the npm registry. The registry name `cbm` belongs to an unrelated package, so do not run `npm install -g cbm`.

To update, run the install command again. To remove: `npm uninstall -g codebymorning`.

### From a clone

```bash
git clone https://github.com/aravindmarri/CodeByMorning.git
cd CodeByMorning
node bin/cbm.js demo
```

## Claude Code plugin

In Claude Code:

```text
/plugin marketplace add aravindmarri/CodeByMorning
/plugin install codebymorning@codebymorning
```

This adds the `codebymorning` skill, which Claude Code shows as `/codebymorning:codebymorning`; it runs the bundled CLI, so the plugin does not need the global install.

Installing from the GitHub source also downloads the project's development tools (TypeScript, Biome and Node type definitions, about 57 MB on Windows): Claude Code runs `npm ci` in a plugin that ships a lockfile, and that installs development dependencies too. CodeByMorning itself needs none of them at run time. Once the package is on the npm registry, the marketplace entry will point at the published package, which carries no lockfile.

## To run real sessions

A session that uses Claude Code as the assistant needs the `claude` command on your PATH and a signed-in account. Check both with:

```bash
cbm doctor
```

Doctor runs `claude --version`, `claude --help` and `claude auth status --json`. None of them starts a model or uses any of your plan's usage. It reports one of:

| Doctor says | Meaning | What happens on `cbm start` |
| --- | --- | --- |
| AI assistant ✗ "not found on PATH" | Claude Code is not installed, or not on PATH. | Refuses to start. |
| Sign-in ✓ "signed in" | Claude Code says it is signed in. | Starts. |
| Sign-in ✗ "installed but not signed in" | Claude Code says it is signed out. | Refuses to start. Run `claude auth login`, then start again. |
| Sign-in ⚠ "was not checked" | An older Claude Code without `claude auth status`, an answer that could not be read, or no answer within 20 seconds. | Starts, with the same warning. Run `claude` once and check that it answers without asking you to sign in. |

Doctor also warns, without refusing, when the stored sign-in says it has already expired or expires before the session's working-time limit (Claude Code may renew it by itself), when Claude Code is signed in with an API key, and when it is set to use a provider other than a Claude account. Only the sign-in state, the kind of sign-in, the provider and the expiry time are read from `claude auth status`; account details such as email addresses and organisation names are never shown, logged or stored.

### What a passing check does not prove

A green doctor means Claude Code is installed and says it is signed in, at the moment you ran it. It cannot establish that:

- your plan has usage left, or will have it later in the night (usage limits are only known when a request is made);
- the network, or Anthropic's service, will be reachable all night;
- the model you chose with `--model` is available to your account;
- the sign-in will still be valid hours from now;
- the session will finish, or that the work will pass its checks.

If the sign-in fails or a usage limit is hit during a session, the session waits or pauses at that call instead of failing (see [troubleshooting.md](troubleshooting.md#during-a-session)). Sign in again if needed, and continue with `cbm resume`.

CodeByMorning uses your existing Claude Code sign-in. It removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the assistant's environment so a key in your shell cannot switch the run to metered API billing. If you want API billing, opt in explicitly: `cbm config set provider.allowApiBilling true`.

## Before leaving it overnight

- Turn off sleep and hibernation for the night. A session runs only while the computer is on, awake and online.
- Run `cbm doctor` and fix anything it flags. If its Sign-in line is a warning rather than a tick, run `claude` once and confirm that it answers without asking you to sign in.
- A session works for at most 8 hours unless you pass `--for` or change `limits.maxDurationMinutes`. `--until` alone does not extend that.
- Start with a short session (`--for 30m`) on a branch you do not care about, and read the report, before trusting a full night.
