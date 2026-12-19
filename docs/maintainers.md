# Maintainer guide

## Day to day

- Every change goes through a pull request with green CI, including the maintainer's own.
- CI runs the suite on Windows, Linux and macOS with Node 22 and 24, runs the demo, runs the .NET example, lints, and checks that `dist/` matches the sources.
- Workflows use least-privilege permissions and actions pinned to commit SHAs. When updating an action, update the SHA and the version comment together.
- Compatibility claims change only with evidence: a test in the suite, or a recorded run added to `evaluations/`.

## Releasing

1. Make sure `main` is green.
2. Update `version` in `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` and the skill's `metadata.version`. The suite fails if they disagree.
3. Add the release to `CHANGELOG.md` under a `## [x.y.z] - YYYY-MM-DD` heading. The release notes are taken from that section.
4. Run `npm run build`, `npm test` and `node bin/cbm.js demo`.
5. Commit, open a pull request, merge.
6. Tag the merge commit and push the tag:

   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

7. The release workflow builds, tests, packs the tarball, writes `SHA256SUMS.txt` and publishes the GitHub release. Check that it finished and that the assets are attached.
8. Install the release on a clean machine or container and run the demo:

   ```bash
   npm install -g github:aravindmarri/CodeByMorning#v0.1.0
   cbm demo --fast
   ```

Nothing is published to the npm registry by this process.

## Verifying a download

```bash
sha256sum -c SHA256SUMS.txt
```

## Triage

- Bugs that can lead to a wrong "verified", a change outside the worktree, or a leaked credential come first.
- Ask for `cbm doctor` output and the `cbm report --share` file when they are missing. Never ask for `report.json`, evidence logs or diffs from a private repository; see [sharing-reports.md](sharing-reports.md).
- Label small, well-scoped issues `good first issue` and say which file to start in.
