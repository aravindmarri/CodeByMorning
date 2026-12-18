# FAQ

**Does it really work unattended all night?**
That has not been shown yet with a real model: a complete unattended run with Claude Code has not been recorded (see [compatibility.md](compatibility.md)). By design it runs while your computer is on, awake and online, your assistant is signed in and has usage left, there is work in the ledger, and the time limit (8 hours by default) has not been reached. It cannot keep your laptop awake or extend a usage limit. A rate-limit or overload error from the assistant, or a usage limit with no reset time, pauses the session until you run `cbm resume`. When it has to stop, it saves its state and tells you how to continue.

**Will it use my Claude subscription or bill my API key?**
Your Claude Code sign-in. API-key variables are removed from the assistant's environment unless you set `provider.allowApiBilling` to true.

**What does a session cost in usage?**
It depends on the request. Each requirement costs at least one implementation call, and there is one planning call and at least one review call. When Claude Code returns a cost figure for a call, the figures are added up and stored in `report.json` under `usage.reportedCostUsd`. The terminal, Markdown and HTML reports do not show it. Calls that fail are not included. CodeByMorning does not estimate savings.

**Can it break my working tree?**
The session works in a separate worktree on a new branch, and the report states whether your branch, commit or uncommitted files changed during the run. It does write its own records to a `.codebymorning/` folder in the repository root. A worktree is not a sandbox, though; see [safety.md](safety.md).

**What if the tests it writes are bad?**
Then "verified" is worth less. The integrity scan catches weakened tests, not weak ones. The report gives the net number of new tests but does not list them; read them in the diff (`cbm review R# --diff`) first.

**Why one requirement at a time?**
Because every verified requirement is a clean checkpoint, and a failed one can be undone without touching the others. Parallel work is on the [roadmap](../ROADMAP.md).

**Can I use it without AI?**
`cbm audit` checks any branch for weakened tests and scope creep, and `cbm demo` shows a whole session. A real session needs an assistant.

**Does it work with assistants other than Claude Code?**
Not yet. The provider interface is small; see [providers.md](providers.md).

**Does it send my code anywhere?**
CodeByMorning makes no network requests of its own and collects no telemetry. Your assistant sends what it reads to its provider, as it does when you use it directly.

**How is this different from a loop script?**
A loop repeats a prompt until the assistant says it is done. CodeByMorning does not ask the assistant whether it is done. It runs the checks, compares them with the baseline, and inspects the diff for weakened tests.
