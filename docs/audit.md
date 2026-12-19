# Audit a branch: `cbm audit`

`cbm audit` checks the commits on a branch for the shortcuts that make a change look finished when it is not: a skipped or deleted test, fewer test cases, a lowered coverage threshold, a changed `test` script, something that looks like a credential, an edit to a protected file, a new dependency. It uses no AI and needs no session, no account and no network. It works on any branch, whoever or whatever wrote it: a coding agent, a colleague, or you.

```bash
git fetch origin
cbm audit --base origin/main
```

## When to use it

- Before you review or merge a branch that a coding agent produced, to see at a glance whether it got to green by weakening the tests.
- On a pull request, as a script or CI step that fails when it finds something blocking.
- On your own branch before you push it.

It is the same integrity and scope scan that a `cbm start` session runs on every attempt (see [verification](verification.md)), applied to an existing branch after the fact.

## Choosing the base

The audit compares `HEAD` with the point where your branch left the base: the merge base of `--base` and `HEAD`. Everything committed on your branch since then is scanned.

**Pass `--base` and fetch it first.** Without `--base`, the audit uses the first of `origin/HEAD`, `origin/main`, `origin/master`, `main`, `master` and `develop` that exists (skipping the branch you are on). That guess is only as good as your local copy of those branches.

A stale base gives wrong answers in both directions. If someone else's commits reached `main` after your last fetch and your branch already contains them, the merge base is older than it should be and their changes are scanned as if they were yours. We reproduced this: a branch that only added one new file was reported as `test-skipped` because the skipped test had been merged upstream by someone else and `origin/main` had not been fetched; after `git fetch origin` the same branch was clean.

So, in a clone:

```bash
git fetch origin
cbm audit --base origin/main
```

If the base does not exist (never fetched, a typo, a remote you do not have), the audit stops with a one-line error and exit status 1, for example:

```text
  ✗ "origin/main" is not a commit or branch in this repository.
```

**Shallow clones do not work.** In a clone made with `--depth 1` there is usually no merge base to find. The audit then stops with a one-line message that the history is too shallow and suggests `git fetch --unshallow`. Use a full clone, or `fetch-depth: 0` in CI.

## Only commits are audited

Uncommitted and untracked changes are not scanned. The audit says how many there are, so you are not misled into thinking they were checked:

```text
  ! 2 uncommitted files are not included; only commits are audited.
```

In `--json` output the same number is `uncommitted`. We checked that a `test.skip` that is only in the working tree, not committed, does not produce a finding; once it is committed, it does. Commit, or stash, before you audit if you want the working tree included.

If the branch has no commits beyond the base, there is nothing to audit. That is not an error (exit status 0):

```text
  ! main has no commits beyond origin/main, so there is nothing to audit.
```

## What blocks

Every finding has a severity. **High and critical findings are blocking**: the audit exits with status 1 when there is at least one. Medium and low findings are printed but do not change the exit status. The rules and their severities are listed in [verification](verification.md#integrity-scan) and [scope findings](verification.md#scope-findings); the ones you are most likely to see on an ordinary branch:

| Blocking (high or critical) | Reported only (medium or low) |
| --- | --- |
| `test-skipped`, `test-deleted`, `tests-removed`, `test-aware-code` | `assertions-removed`, `check-suppressed` |
| `quality-threshold-lowered`, `quality-config-removed`, `check-command-changed` | `quality-config-changed` |
| `possible-secret` (critical) | `possible-secret` for a generic `password = ...` assignment (medium) |
| `protected-path` | `dependency-added` |
| `diff-incomplete` | `config-changed`, `too-many-files`, `change-too-large` (low) |

Three things surprise people on ordinary branches:

- **Protected paths.** The built-in protected paths include `.github/workflows/**`, `.env` files, keys, `CLAUDE.md`, `AGENTS.md`, `.claude/` and `.codebymorning/`. A branch that edits a workflow file is reported as `protected-path` and blocks, by design: those are the files an agent should not change to get itself through review. If a human made that change on purpose, review it and treat the exit status accordingly.
- **Size limits.** A branch larger than `limits.maxChangedFiles` (default 60) or `limits.maxChangedLines` (default 4000) is reported as a low `too-many-files` or `change-too-large` finding that suggests reviewing it in parts; it does not change the exit status. Sessions still reject changes over these limits.
- **Very large diffs.** The audit reads at most 32,000,000 characters of diff. Beyond that it scans the file sections it read whole and adds a blocking `diff-incomplete` finding, because a weakened test in the unread part cannot be ruled out; it never reports such a branch as clean. In `--json` output, `complete` is `false`.

The settings are read from `.codebymorning/config.json` in the checkout being audited. A branch that changes that file is itself reported as `protected-path`.

## Exit status

| Status | Meaning |
| --- | --- |
| `0` | The audit ran and found nothing blocking. This includes "nothing to audit". |
| `1` | The audit ran and found at least one blocking finding, **or** the audit could not run (not a git repository, no commits, base not found, git failure). |

Because both cases use 1, a script that needs to tell them apart should use `--json`: when the audit ran, standard output is a JSON document; when it could not run, standard output is empty and the reason is on standard error.

## `--json` for scripts and CI

```bash
cbm audit --base origin/main --json
```

prints one JSON object. From a real run on a branch that changed `a.test.js` to `test.skip(...)`:

```json
{
  "base": "6daeee73fb84ea614a88dbd6355c25db94c12bab",
  "baseRef": "origin/main",
  "head": "bb1801ef66762fb8df2e67b45f985a227248e98a",
  "branch": "skip",
  "files": [
    { "path": "a.test.js", "status": "M", "added": 1, "deleted": 1 }
  ],
  "findings": [
    {
      "source": "integrity",
      "rule": "test-skipped",
      "severity": "high",
      "file": "a.test.js",
      "message": "a.test.js gained a skipped test.",
      "detail": "test.skip('adds', () => { assert.equal(1 + 1, 2); });"
    }
  ],
  "blocking": 1,
  "uncommitted": 0
}
```

| Field | Meaning |
| --- | --- |
| `base`, `baseRef` | The merge-base commit that was compared against, and the ref you passed (or the one that was chosen). |
| `head`, `branch` | The commit and branch that were audited. |
| `files` | Every changed file, with its status and added and deleted line counts. |
| `findings` | Every finding, including medium, low and info ones. `blocking` counts the high and critical ones. |
| `uncommitted` | Changed or untracked files in the working tree that were not audited. |

Newer builds may add fields; ignore the ones you do not use.

## A clean audit is not a certificate

A clean audit means the diff contains none of the patterns above. It does not mean the change is correct, complete or safe: the audit does not run your tests, does not read the requirements, and cannot see a weakened test that does not match a known pattern. The audit says so itself:

```text
  ✓ No weakened checks, protected-path changes or new dependencies found.
  This is a diff-based audit. It does not prove the change is correct.
```

Run your tests and review the change as you normally would. To have the tests run and every claim checked against them, use a session (`cbm start`) instead.

## In CI (example, not yet tested in CI)

The workflow below is an **illustration only**. It has not been run in GitHub Actions, and it can only work **after a public, tagged release**: while the repository is private, `npx github:aravindmarri/CodeByMorning#<tag>` cannot be fetched. Replace `<tag>` with a released tag and pin it; do not use a moving branch.

```yaml
# Example, not yet tested in CI.
name: audit
on:
  pull_request:          # not pull_request_target: never run a pull request's code with write access or secrets
permissions:
  contents: read
jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<full-commit-sha>   # pin to a commit
        with:
          fetch-depth: 0                             # the audit needs the merge base; shallow clones fail
      - uses: actions/setup-node@<full-commit-sha>
        with:
          node-version: 22
      - name: Audit the pull request's commits
        run: |
          git fetch --no-tags origin "${{ github.base_ref }}"
          npx --yes github:aravindmarri/CodeByMorning#<tag> audit --base "origin/${{ github.base_ref }}"
```

Why it is written this way:

- `pull_request`, not `pull_request_target`, so the job runs with a read-only token and without repository secrets, even for pull requests from forks.
- `permissions: contents: read` and no other permissions.
- `fetch-depth: 0` so that the merge base exists.
- The base is fetched explicitly, so the comparison is against the current target branch.
- On `pull_request`, `actions/checkout` checks out a merge commit of the pull request into the base by default. The audit then compares that merge commit with the base, which is the pull request's own change. If you want to audit the pull request's head instead, check out `${{ github.event.pull_request.head.sha }}`.

## Requirements

Node.js 22 or later and git. Nothing else: no AI assistant, no account, no network access beyond what `git fetch` needs.
