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

/**
 * What the assistant says about its own sign-in. `unknown` covers an assistant that cannot say (an older
 * version), output that cannot be read, and no answer in time; it is a warning, never a reason to refuse.
 */
export interface AuthStatus {
  state: 'signed_in' | 'signed_out' | 'unknown';
  /** One line for people. Never contains account details. */
  detail: string;
  /** A coarse category only: how the sign-in is paid for, not who it belongs to. */
  method?: 'subscription' | 'api_key' | 'other';
  /** When the stored sign-in says it expires, as an ISO time. */
  expiresAt?: string;
  /** Things worth knowing that do not stop a session from starting. */
  warnings: string[];
}

export interface ProviderHealth {
  /** True when the assistant is installed and answers. Says nothing about the sign-in. */
  available: boolean;
  detail: string;
  version?: string;
  /** Present when the provider can check its sign-in. */
  auth?: AuthStatus;
}

export interface HealthOptions {
  /** The working time the session plans to use, so a sign-in that expires sooner can be flagged. */
  plannedMinutes?: number;
  /** How long to wait for each status command. */
  timeoutMs?: number;
}

/**
 * An AI coding assistant the engine can drive. The engine owns orchestration,
 * verification and state; a provider only proposes plans, edits and opinions.
 */
export interface Provider {
  readonly name: string;
  /** True for scripted providers used by the demo and tests. Always shown in reports. */
  readonly simulated: boolean;
  health(options?: HealthOptions): Promise<ProviderHealth>;
  plan(ctx: ProviderContext, input: PlanInput): Promise<ProviderResult<{ plan: unknown; costUsd?: number }>>;
  implement(ctx: ProviderContext, input: ImplementInput): Promise<ProviderResult<ImplementOutput>>;
  review(ctx: ProviderContext, input: ReviewInput): Promise<ProviderResult<ReviewOutput>>;
}
