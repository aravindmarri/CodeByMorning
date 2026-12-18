# Security policy

## Supported versions

Security fixes are made on the latest release only.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**. Include what you found, how to reproduce it, and what an attacker could do with it.

You can expect an acknowledgement within seven days. This is a volunteer project, so fixes are made as time allows; you will be told what is planned and credited in the release notes unless you prefer otherwise.

## What counts

CodeByMorning runs an AI assistant unattended, so these are in scope:

- A way for repository content or an assistant's output to make the engine run a command outside the documented restrictions.
- A way to get a change to a protected path, or outside the worktree, committed by a session.
- A way to get a requirement marked verified without its checks passing.
- Credentials written to session state, logs or reports despite redaction.
- A way to make a session push, merge, publish or deploy.

Not in scope, because the documentation already says so: a worktree is not a sandbox, and running a project's tests runs that project's code. See [docs/safety.md](docs/safety.md).
