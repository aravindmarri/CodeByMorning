# Providers

A provider is the part of CodeByMorning that talks to an AI assistant. The engine never calls a model directly; it asks a provider to plan, to implement one requirement, or to review, and treats whatever comes back as a claim to check.

## The interface

```ts
interface Provider {
  readonly name: string;
  readonly simulated: boolean;
  health(): Promise<ProviderHealth>;
  plan(ctx, input): Promise<ProviderResult<{ plan: unknown }>>;
  implement(ctx, input): Promise<ProviderResult<{ claim: 'complete' | 'partial' | 'blocked'; summary: string; blocker?: string }>>;
  review(ctx, input): Promise<ProviderResult<{ verdicts: ReviewVerdict[]; notes: string[] }>>;
}
```

A failure has a `kind`: `usage_limit` (optionally with a reset time), `unavailable`, `timeout` or `error`. The engine decides what to do with each. The definitions are in [`src/providers/types.ts`](../src/providers/types.ts).

## Claude Code

[`src/providers/claude-code.ts`](../src/providers/claude-code.ts) starts a new `claude -p --output-format json` process for each plan, attempt and review, with the prompt on standard input. Each invocation has a fresh context, an explicit tool allow-list, an explicit deny-list, and a settings file that installs the guard hook. It uses whatever sign-in Claude Code already has.

## Simulated agent

[`src/providers/scripted.ts`](../src/providers/scripted.ts) applies pre-written edits and makes pre-written claims. It exists so the engine can be demonstrated and tested without a model, including the cases where an agent claims success it did not achieve. Run any script with:

```bash
cbm start "<request>" --script path/to/script.json
```

Reports from such a session are labelled "simulated agent".

## Adding a provider

1. Implement `Provider` in `src/providers/<name>.ts`. Map the assistant's limit and sign-in messages to failure kinds; that is most of the work.
2. Restrict tools as far as the assistant allows, and document what it cannot restrict in [safety.md](safety.md).
3. Register it in `makeProvider` in `src/cli/main.ts`.
4. Add classification tests modelled on the Claude Code ones in `tests/unit.test.ts`.
5. Add a row to [compatibility.md](compatibility.md), marked Experimental until an end-to-end run is recorded.
