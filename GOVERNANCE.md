# Governance

CodeByMorning is maintained by [Aravind Marri](https://github.com/aravindmarri), who makes the final decisions on direction, releases and what is merged.

## How decisions are made

- Small changes are decided in the pull request.
- Changes to behaviour that users rely on (what "verified" means, what a session may do without asking, the state format) are discussed in an issue first.
- Three things do not change by pull request alone: a session never merges, pushes or deploys on its own; only the engine marks a requirement verified; reports contain only recorded facts.

## Becoming a maintainer

Contributors who have landed several substantial changes and reviewed others' work may be invited to become maintainers with commit access. There is no fixed threshold.

## Releases

Releases are cut from `main` by a maintainer following [docs/maintainers.md](docs/maintainers.md). Every release has a changelog entry and published checksums.

## Changes to this document

Proposed by pull request and decided by the maintainer.
