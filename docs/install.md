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

This installs two names for the same program: `cbm` and `codebymorning`. To install a specific release, add the tag: `npm install -g github:aravindmarri/CodeByMorning#v0.1.0`.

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

This adds the `/codebymorning` skill, which runs the bundled CLI. The plugin does not need the global install.

## To run real sessions

A session that uses Claude Code as the assistant needs the `claude` command on your PATH and a signed-in account. Check that it is installed with:

```bash
cbm doctor
```

`cbm doctor` does not check the sign-in. Run `claude` once and confirm that it answers. If the sign-in is missing or expired, the session pauses at its first call to the assistant and tells you to sign in and run `cbm resume`.

CodeByMorning uses your existing Claude Code sign-in. It removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the assistant's environment so a key in your shell cannot switch the run to metered API billing. If you want API billing, opt in explicitly: `cbm config set provider.allowApiBilling true`.

## Before leaving it overnight

- Turn off sleep and hibernation for the night. A session runs only while the computer is on, awake and online.
- Run `cbm doctor` and fix anything it flags, and confirm that `claude` is signed in.
- A session works for at most 8 hours unless you pass `--for` or change `limits.maxDurationMinutes`. `--until` alone does not extend that.
- Start with a short session (`--for 30m`) on a branch you do not care about, and read the report, before trusting a full night.
