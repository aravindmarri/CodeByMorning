# Providers

A provider is the part of CodeByMorning that talks to an AI assistant. The engine never calls a model directly; it asks a provider to plan, to implement one requirement, or to review, and treats whatever comes back as a claim to check.

## The interface

```ts
interface Provider {
  readonly name: string;
  readonly simulated: boolean;
  health(options?: { plannedMinutes?: number; timeoutMs?: number }): Promise<ProviderHealth>;
  plan(ctx, input): Promise<ProviderResult<{ plan: unknown }>>;
  implement(ctx, input): Promise<ProviderResult<{ claim: 'complete' | 'partial' | 'blocked'; summary: string; blocker?: string }>>;
  review(ctx, input): Promise<ProviderResult<{ verdicts: ReviewVerdict[]; notes: string[] }>>;
}
```

A successful result may also carry `costUsd`. A failure has a `kind`: `usage_limit` (optionally with a reset time), `unavailable`, `timeout` or `error`. The engine decides what to do with each: `usage_limit` and `unavailable` pause the session without using up an attempt, while a `timeout` or `error` during implementation counts as a failed attempt. During planning any failure pauses the session, and during review any failure skips the review. The definitions are in [`src/providers/types.ts`](../src/providers/types.ts).

## Claude Code

[`src/providers/claude-code.ts`](../src/providers/claude-code.ts) starts a new `claude -p --output-format json` process for each plan, attempt and review, with the prompt on standard input. Each invocation has a fresh context, an explicit tool allow-list, an explicit deny-list, and a settings file that installs the guard hook. Before the first invocation of a run the provider runs the guard command itself, and starts no assistant if the guard does not deny a `git push`. It uses whatever sign-in Claude Code already has.

`health()` runs `claude --version`, then, when `claude --help` lists an `auth` command, `claude auth status --json`, and returns `auth.state` as `signed_in`, `signed_out` or `unknown`. An older Claude Code is never sent `auth status`, because it could read the words as a prompt. Only `loggedIn`, a coarse category of `authMethod` (subscription, API key, other), whether `apiProvider` is `firstParty`, and `loginExpiresAt` are used; the rest of the output, which includes account details, is ignored. `cbm doctor` shows the result, and `cbm start` and `cbm plan` refuse to start when the state is `signed_out`. `unknown` is only a warning. A provider that cannot check its sign-in leaves `auth` out.

## Simulated agent

[`src/providers/scripted.ts`](../src/providers/scripted.ts) applies pre-written edits and makes pre-written claims. It exists so the engine can be demonstrated and tested without a model, including the cases where an agent claims success it did not achieve. Run any script with:

```bash
cbm start "<request>" --script path/to/script.json
```

Reports from such a session are labelled "simulated agent".

### The `script.json` format

The format is defined by the `Script` and `ScriptStep` types in [`src/providers/scripted.ts`](../src/providers/scripted.ts). A script is one JSON object:

```json
{
  "request": "Add a slugify helper",
  "plan": {
    "requirements": [
      {
        "title": "Add slugify",
        "acceptance": ["slugify('A b') returns 'a-b'"],
        "files": ["src/slug.js", "tests/slug.test.js"],
        "verification": [{ "description": "Slug tests", "command": "node --test tests/slug.test.js" }]
      }
    ]
  },
  "steps": {
    "R1": [
      { "overlay": "R1-attempt-1", "claim": "complete", "summary": "Added slugify with tests." },
      { "files": { "src/slug.js": "export const slugify = (s) => s.trim().toLowerCase().replace(/\\s+/g, '-');\n", "notes.txt": null }, "summary": "Fixed the spacing bug." }
    ]
  },
  "reviews": [
    { "verdicts": [{ "requirementId": "R1", "verdict": "approve", "reason": "Matches the criterion." }], "notes": [] }
  ]
}
```

| Key | Meaning |
| --- | --- |
| `plan` | The plan the simulated planner returns. It has the same shape as a plan file for `--plan` (see [writing-requests.md](../skills/codebymorning/references/writing-requests.md)). The plan comes from the script unless you pass `--plan` or `--focus`. |
| `planFail` | Instead of a plan, make planning fail with this failure kind (see below). |
| `steps` | An object keyed by requirement id. The engine numbers requirements `R1`, `R2`, ... in plan order, whatever ids the plan uses, so use those. Each value is a list of steps, one per attempt. |
| `reviews` | A list with one entry per review round. |
| `request` | Not read by `cbm start --script`. The demo and `examples/run-example.mjs` read it and pass it as the request. |

Each call to implement a requirement uses the next step in that requirement's list. A correction after a review rejection is one more call and uses the next step too. When the list is used up, the last step is repeated. A requirement with no steps claims `complete` and changes nothing.

A step can contain:

| Key | Meaning |
| --- | --- |
| `overlay` | A folder, relative to the folder that holds `script.json`, whose files are copied over the worktree. Existing files are overwritten; nothing is deleted. |
| `files` | Inline edits, applied after the overlay: an object of path to file content. A value of `null` deletes that file. |
| `claim` | What the agent says afterwards: `complete` (the default), `partial` or `blocked`. |
| `summary` | The agent's summary. Defaults to "Scripted change applied." |
| `blocker` | The reason given with a `blocked` claim. |
| `fail` | Make this call fail without editing anything. One of the failure kinds `usage_limit`, `unavailable`, `timeout` or `error`. |
| `resetInMs` | With `"fail": "usage_limit"`: the limit is reported as resetting this many milliseconds from now. Without it no reset time is given. |
| `delayMs` | Wait this long before acting. The demo sets it so the output can be read. |

A review entry contains `verdicts`, a list of `{ "requirementId", "verdict", "reason" }` where `verdict` is `approve`, `reject` or `uncertain`; optionally `notes`, a list of strings; and optionally `fail`, a failure kind that makes that review round fail. If the engine asks for a review round that the script does not list, every requirement under review is approved with the reason "Scripted approval."

Two complete scripts with overlay folders are in [`demo/script`](../demo/script) and [`examples/dotnet-inventory/script`](../examples/dotnet-inventory/script).

## Adding a provider

1. Implement `Provider` in `src/providers/<name>.ts`. Map the assistant's limit and sign-in messages to failure kinds; that is most of the work.
2. Restrict tools as far as the assistant allows, and document what it cannot restrict in [safety.md](safety.md).
3. Register it in `makeProvider` in `src/cli/main.ts`.
4. Add classification tests modelled on the Claude Code ones in `tests/unit.test.ts`.
5. Add a row to [compatibility.md](compatibility.md), marked Experimental until an end-to-end run is recorded.
