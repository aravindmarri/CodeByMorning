import { cpSync, existsSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { ReviewVerdict } from '../core/types.js';
import { ensureDir } from '../util/fs.js';
import type { ImplementInput, ImplementOutput, PlanInput, Provider, ProviderContext, ProviderFailure, ProviderHealth, ProviderResult, ReviewInput, ReviewOutput } from './types.js';

/** One scripted agent turn: the edits it makes and what it then claims. */
export interface ScriptStep {
  /** Directory (relative to the script directory) whose contents are copied over the worktree. */
  overlay?: string;
  /** Inline file contents by path. `null` deletes the file. */
  files?: Record<string, string | null>;
  claim?: 'complete' | 'partial' | 'blocked';
  summary?: string;
  blocker?: string;
  /** Simulate a provider failure instead of doing any work. */
  fail?: ProviderFailure['kind'];
  /** For a simulated usage limit: milliseconds until it "resets". */
  resetInMs?: number;
  /** Simulated thinking time, so the demo is readable. */
  delayMs?: number;
}

export interface Script {
  plan?: unknown;
  planFail?: ProviderFailure['kind'];
  /** Steps per requirement id, consumed one per call. The last step repeats if more calls arrive. */
  steps: Record<string, ScriptStep[]>;
  /** Review results per round. */
  reviews?: Array<{ verdicts: ReviewVerdict[]; notes?: string[]; fail?: ProviderFailure['kind'] }>;
}

/**
 * A deterministic stand-in for an AI assistant. It applies pre-written edits
 * and makes pre-written claims, so the engine's real verification can be
 * demonstrated and tested without a model. Reports always label it simulated.
 */
export class ScriptedProvider implements Provider {
  readonly name = 'scripted';
  readonly simulated = true;
  readonly calls: Array<{ kind: 'plan' | 'implement' | 'review'; requirementId?: string; feedback?: string[] }> = [];
  private readonly counters = new Map<string, number>();
  private reviewRound = 0;

  constructor(
    private readonly script: Script,
    private readonly scriptDir?: string,
    private readonly now: () => number = Date.now,
  ) {}

  async health(): Promise<ProviderHealth> {
    return { available: true, detail: 'Scripted provider (simulated agent, no AI model involved).' };
  }

  async plan(_ctx: ProviderContext, _input: PlanInput): Promise<ProviderResult<{ plan: unknown }>> {
    this.calls.push({ kind: 'plan' });
    if (this.script.planFail) return failure(this.script.planFail, this.now());
    if (!this.script.plan) return { ok: false, kind: 'error', message: 'The script has no plan.' };
    return { ok: true, plan: structuredClone(this.script.plan) };
  }

  async implement(ctx: ProviderContext, input: ImplementInput): Promise<ProviderResult<ImplementOutput>> {
    const id = input.requirement.id;
    this.calls.push({ kind: 'implement', requirementId: id, feedback: input.feedback });
    const steps = this.script.steps[id] ?? [];
    const index = this.counters.get(id) ?? 0;
    this.counters.set(id, index + 1);
    const step = steps[Math.min(index, steps.length - 1)];
    if (!step) return { ok: true, claim: 'complete', summary: 'No scripted step for this requirement; nothing was changed.' };
    if (step.delayMs) await new Promise((resolve) => setTimeout(resolve, step.delayMs));
    if (step.fail) return failure(step.fail, this.now(), step.resetInMs);

    if (step.overlay) {
      if (!this.scriptDir) throw new Error('An overlay step needs a script directory.');
      const source = join(this.scriptDir, step.overlay);
      if (!existsSync(source)) throw new Error(`Scripted overlay not found: ${source}`);
      cpSync(source, ctx.cwd, { recursive: true, force: true });
      // A copy can keep the source's old modification time. An agent's edits are always fresh, and
      // incremental builds (MSBuild, make) rely on that to notice the change.
      const now = new Date();
      for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) utimesSync(join(ctx.cwd, relative(source, join(entry.parentPath, entry.name))), now, now);
      }
    }
    for (const [path, content] of Object.entries(step.files ?? {})) {
      const target = join(ctx.cwd, path);
      if (content === null) {
        rmSync(target, { force: true });
      } else {
        ensureDir(dirname(target));
        writeFileSync(target, content, 'utf8');
      }
    }
    return {
      ok: true,
      claim: step.claim ?? 'complete',
      summary: step.summary ?? 'Scripted change applied.',
      ...(step.blocker ? { blocker: step.blocker } : {}),
    };
  }

  async review(_ctx: ProviderContext, input: ReviewInput): Promise<ProviderResult<ReviewOutput>> {
    this.calls.push({ kind: 'review' });
    const round = this.script.reviews?.[this.reviewRound++];
    if (round?.fail) return failure(round.fail, this.now());
    if (!round) {
      return { ok: true, verdicts: input.requirements.map((r) => ({ requirementId: r.id, verdict: 'approve' as const, reason: 'Scripted approval.' })), notes: [] };
    }
    return { ok: true, verdicts: structuredClone(round.verdicts), notes: round.notes ?? [] };
  }
}

function failure(kind: ProviderFailure['kind'], now: number, resetInMs?: number): ProviderFailure {
  const messages: Record<ProviderFailure['kind'], string> = {
    usage_limit: "You've hit your session limit (simulated).",
    unavailable: 'The AI provider is not available (simulated).',
    timeout: 'The agent did not finish within its time budget (simulated).',
    error: 'The agent ended with an error (simulated).',
  };
  return { ok: false, kind, message: messages[kind], ...(resetInMs !== undefined ? { resetAt: new Date(now + resetInMs).toISOString() } : {}) };
}
