import type { ChildProcess } from 'node:child_process';
import type { Requirement, ReviewVerdict, Session } from '../core/types.js';

export interface ProviderFailure {
  ok: false;
  /** `usage_limit` and `unavailable` pause the session; `timeout` and `error` count against the attempt budget. */
  kind: 'usage_limit' | 'unavailable' | 'timeout' | 'error';
  message: string;
  /** When the provider said the limit resets, if it said. */
  resetAt?: string;
}

export type ProviderResult<T> = ({ ok: true } & T) | ProviderFailure;

export interface ProviderContext {
  /** The isolated worktree. Providers must not touch anything outside it. */
  cwd: string;
  session: Session;
  sessionDir: string;
  timeoutMs: number;
  /** Lets the engine stop a running agent on `cbm stop` or at the deadline. */
  onSpawn?: (child: ChildProcess) => void;
}

export interface PlanInput {
  request: string;
  stack: string[];
  checkCommands: string[];
  allowedCommands: string[];
  instructionFiles: string[];
}

export interface ImplementInput {
  requirement: Requirement;
  attempt: number;
  purpose: 'implement' | 'correct';
  /** Evidence-based feedback from the engine about why the previous attempt was rejected. */
  feedback: string[];
  others: Array<{ id: string; title: string; status: string }>;
}

export interface ImplementOutput {
  /** What the agent says happened. The engine records this and then checks for itself. */
  claim: 'complete' | 'partial' | 'blocked';
  summary: string;
  blocker?: string;
  costUsd?: number;
}

export interface ReviewInput {
  requirements: Requirement[];
  diff: string;
  baseCommit: string;
}

export interface ReviewOutput {
  verdicts: ReviewVerdict[];
  notes: string[];
  costUsd?: number;
}

export interface ProviderHealth {
  available: boolean;
  detail: string;
  version?: string;
}

/**
 * An AI coding assistant the engine can drive. The engine owns orchestration,
 * verification and state; a provider only proposes plans, edits and opinions.
 */
export interface Provider {
  readonly name: string;
  /** True for scripted providers used by the demo and tests. Always shown in reports. */
  readonly simulated: boolean;
  health(): Promise<ProviderHealth>;
  plan(ctx: ProviderContext, input: PlanInput): Promise<ProviderResult<{ plan: unknown; costUsd?: number }>>;
  implement(ctx: ProviderContext, input: ImplementInput): Promise<ProviderResult<ImplementOutput>>;
  review(ctx: ProviderContext, input: ReviewInput): Promise<ProviderResult<ReviewOutput>>;
}
