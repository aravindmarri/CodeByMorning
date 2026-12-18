# Releasing and publishing

This page covers what the release workflow does, how to rehearse a release without publishing anything, how to switch on npm publishing, and how dependency review behaves while the repository is private. The day-to-day release steps are in [maintainers.md](maintainers.md).

## What is automated

| Trigger | Job | Result |
| --- | --- | --- |
| Push of a `vX.Y.Z` tag | `release` | Checks the tag against `package.json`, builds, checks `dist/` matches the sources, runs the suite and the demo, packs the tarball, writes `SHA256SUMS.txt`, and creates the GitHub release with notes taken from the matching `CHANGELOG.md` section. Fails if that section is missing. |
| Manual run, `publish-npm` off | `release` | The same, for an existing tag (use it if the tag push run failed for a reason outside the code). |
| Manual run, `publish-npm` on | `npm` | Downloads the tarball and `SHA256SUMS.txt` attached to that tag's GitHub release, verifies the checksum, and publishes that exact tarball to npm with provenance. Skipped unless the repository variable `NPM_TRUSTED_PUBLISHING` is `true`. |

The npm job never rebuilds: what reaches npm is byte for byte the tarball on the GitHub release.

## Rehearsing a release locally

Nothing here creates a tag, a release or a registry entry.

```bash
# 1. Versions agree (the suite also checks this)
node -p "require('./package.json').version"
node -p "require('./.claude-plugin/plugin.json').version"
node -p "require('./.claude-plugin/marketplace.json').plugins[0].version"
node bin/cbm.js --version

# 2. Release notes the workflow would use
version=$(node -p "require('./package.json').version")
awk -v v="$version" '$0 ~ "^## \\[" v "\\]" {on=1; next} on && /^## \[/ {exit} on' CHANGELOG.md

# 3. Tarball and checksum
npm pack --pack-destination /tmp/cbm-release
(cd /tmp/cbm-release && sha256sum codebymorning-*.tgz > SHA256SUMS.txt && sha256sum -c SHA256SUMS.txt)

# 4. What npm would publish
npm publish --dry-run
```

## Installing from a tarball

The release tarball installs without the registry, which is also how CI checks the package:

```bash
mkdir try-cbm && cd try-cbm
npm init -y
npm install /path/to/codebymorning-0.1.0.tgz
npx --no-install cbm --version
npx --no-install cbm demo --fast
```

`npm install -g /path/to/codebymorning-0.1.0.tgz` installs it globally instead.

## Switching on npm publishing (owner only)

The package name `codebymorning` was unclaimed on the registry when this was written; check again with `npm view codebymorning name` (a 404 means it is free). The name `cbm` belongs to an unrelated package; the `cbm` command name is unaffected.

1. Make the repository public. npm provenance is only generated for public source repositories.
2. Sign in to npmjs.com with two-factor authentication enabled.
3. If npm does not let you add a trusted publisher before the package exists, publish the first release by hand from its GitHub release tarball (`gh release download v0.1.0 --pattern '*.tgz' --pattern SHA256SUMS.txt`, `sha256sum -c SHA256SUMS.txt`, `npm publish codebymorning-0.1.0.tgz --access public`; this first version has no provenance). Then, on the package's settings page, add a trusted publisher of type GitHub Actions with owner `aravindmarri`, repository `CodeByMorning`, workflow `release.yml` and environment `npm`.
4. In the repository settings, create the `npm` environment and add yourself as a required reviewer, so every publish waits for approval.
5. Add the repository variable `NPM_TRUSTED_PUBLISHING` with the value `true`.
6. Tag and release as usual. When the GitHub release exists, run the Release workflow by hand with the tag and `publish-npm` ticked, and approve the deployment.
7. Check the package page shows the provenance badge, then install it on a clean machine: `npm install -g codebymorning && cbm demo --fast`.
8. Update the install instructions that say the package is not on the registry.

Trusted publishing needs npm 11.5.1 or later; the job uses Node 24 and stops with a clear failure if its npm is older. No npm token is stored in the repository. If trusted publishing cannot be used, a granular automation token stored as the secret `NPM_TOKEN` and passed to the publish step as `NODE_AUTH_TOKEN` is the fallback; prefer trusted publishing.

## Dependency review while the repository is private

GitHub's dependency review action reads the dependency graph. For a private repository on a personal account the dependency graph is not available without GitHub Code Security, so the action fails with `Forbidden`. The dependency review workflow therefore:

- runs the GitHub dependency review only when the repository is public, failing on advisories of moderate severity or higher;
- while the repository is private, skips that job (it shows as skipped, not passed), posts a notice explaining why, summarises the package versions changed in `package-lock.json`, runs `npm audit --audit-level=moderate --omit=dev` as a blocking check, and reports a full `npm audit` as a warning.

To get the full review, make the repository public (dependency graph and review are free for public repositories) or enable GitHub Code Security for it. Nothing in the workflow needs to change.
