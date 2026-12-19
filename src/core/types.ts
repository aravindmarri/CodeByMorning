export const SCHEMA_VERSION = 1;

export type RequirementStatus = 'pending' | 'in_progress' | 'implemented' | 'verified' | 'partially_verified' | 'blocked' | 'failed' | 'deferred';

export type Priority = 'must' | 'should' | 'could';

export interface VerificationSpec {
  id: string;
  /** `command` is run by the engine. `manual` needs a human and can never produce `verified` on its own. */
  kind: 'command' | 'manual';
  description: string;
  command?: string;
}

export type EvidenceKind = 'command' | 'regression' | 'review' | 'integrity' | 'note';

export interface Evidence {
  at: string;
  kind: EvidenceKind;
  passed: boolean;
  summary: string;
  verificationId?: string;
  command?: string;
  exitCode?: number | null;
  /** Path relative to the session directory. */
  logFile?: string;
  commit?: string;
  durationMs?: number;
}

export interface StatusChange {
  at: string;
  status: RequirementStatus;
  reason: string;
}

export interface Requirement {
  id: string;
  title: string;
  /** The words of the original request this requirement came from. */
  original: string;
  acceptance: string[];
  priority: Priority;
  dependsOn: string[];
  status: RequirementStatus;
  /** Paths or globs the plan expects this requirement to touch. */
  files: string[];
  verification: VerificationSpec[];
  evidence: Evidence[];
  risk: string;
  attempts: number;
  blocker?: string;
  /** What the agent last said about this requirement. Never trusted on its own. */
  claim?: 'complete' | 'partial' | 'blocked';
  claimSummary?: string;
  commits: string[];
  changedFiles: string[];
  history: StatusChange[];
}

export type CheckKind = 'build' | 'test' | 'lint' | 'typecheck' | 'custom';

export interface CheckSpec {
  id: string;
  name: string;
  kind: CheckKind;
  command: string;
  timeoutSec?: number;
}

export interface TestCounts {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  failedNames: string[];
}

export interface CheckRun {
  checkId: string;
  name: string;
  kind: CheckKind;
  command: string;
  phase: 'baseline' | 'attempt' | 'final';
  at: string;
  exitCode: number | null;
  passed: boolean;
  timedOut: boolean;
  durationMs: number;
  logFile?: string;
  tests?: TestCounts;
  /**
   * Set when the output was so long that even its test-result lines could not all be kept, so
   * `tests` may be missing failures or undercount. Such a run cannot be compared reliably.
   */
  outputIncomplete?: boolean;
  /** Set when the tool itself is missing rather than failing. */
  unavailable?: string;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export type FindingSource = 'integrity' | 'scope' | 'security' | 'review' | 'regression' | 'engine';

export interface Finding {
  id: string;
  at: string;
  source: FindingSource;
  rule: string;
  severity: Severity;
  message: string;
  file?: string;
  requirementId?: string;
  /** `open` needs a human. `reverted` and `corrected` were dealt with during the run. */
  resolution: 'open' | 'reverted' | 'corrected' | 'accepted';
  detail?: string;
}

export type AttemptOutcome =
  | 'verified'
  | 'partially_verified'
  | 'verification_failed'
  | 'integrity_rejected'
  | 'no_changes'
  | 'blocked'
  | 'provider_error'
  | 'usage_limit'
  | 'timeout'
  | 'stuck'
  | 'interrupted';

export interface AttemptRecord {
  requirementId: string;
  number: number;
  purpose: 'implement' | 'correct';
  startedAt: string;
  endedAt?: string;
  outcome?: AttemptOutcome;
  claim?: 'complete' | 'partial' | 'blocked';
  summary?: string;
  /** Stable digest of what failed, used to notice the same failure repeating. */
  failureSignature?: string;
  diffHash?: string;
  commit?: string;
  /** Rejected work is kept as a patch so nothing is lost. Relative to the session directory. */
  patchFile?: string;
  filesChanged?: number;
  providerDurationMs?: number;
  costUsd?: number;
}

export interface ReviewVerdict {
  requirementId: string;
  verdict: 'approve' | 'reject' | 'uncertain';
  reason: string;
}

export interface ReviewRecord {
  at: string;
  simulated: boolean;
  verdicts: ReviewVerdict[];
  notes: string[];
  round: number;
}

export interface Limits {
  maxDurationMinutes: number;
  maxAttemptsPerRequirement: number;
  maxChangedFiles: number;
  maxChangedLines: number;
  /** Seconds one agent invocation may run before it is stopped. */
  attemptTimeoutSec: number;
  checkTimeoutSec: number;
  /** Time kept back before the deadline for final verification and the report. */
  reserveMinutes: number;
  /** Longest the engine will wait for a usage limit to reset before pausing. */
  maxUsageWaitMinutes: number;
}

export interface Config {
  limits: Limits;
  allowedPaths: string[];
  protectedPaths: string[];
  /** Command prefixes the engine may run for requirement verification. */
  allowedCommands: string[];
  allowNewDependencies: boolean;
  checks: CheckSpec[];
  /** Commands run once in the fresh worktree before the baseline (for example "npm ci"). */
  setup: string[];
  /** Credential-looking variable names that checks and the agent may still see. */
  keepEnv: string[];
  worktreeDir: string;
  review: { enabled: boolean };
  provider: {
    name: string;
    model?: string;
    /** When false (the default) API-key variables are removed so the subscription login is used. */
    allowApiBilling: boolean;
    extraAllowedTools: string[];
  };
  report: { greetingName?: string };
}

export type SessionStatus = 'planned' | 'running' | 'paused' | 'stopped' | 'completed' | 'failed';

export type PauseReason = 'usage_limit' | 'deadline' | 'user_stop' | 'provider_unavailable' | 'crash' | 'error';

export interface RepoSnapshot {
  root: string;
  name: string;
  baseBranch: string;
  baseCommit: string;
  dirtyFiles: string[];
  /** Digest of `git status` plus file contents of the dirty files, to prove the user's work was untouched. */
  dirtyFingerprint: string;
}

export interface Session {
  schemaVersion: number;
  id: string;
  createdAt: string;
  updatedAt: string;
  request: string;
  mode: 'overnight' | 'focus' | 'plan' | 'demo';
  status: SessionStatus;
  pauseReason?: PauseReason;
  pauseDetail?: string;
  repo: RepoSnapshot;
  workspace?: { path: string; branch: string; lastCheckpoint: string };
  deadline?: string;
  config: Config;
  stack: string[];
  checks: CheckSpec[];
  baseline: CheckRun[];
  final: CheckRun[];
  requirements: Requirement[];
  attempts: AttemptRecord[];
  findings: Finding[];
  reviews: ReviewRecord[];
  provider: { name: string; simulated: boolean; model?: string };
  usage: { providerCalls: number; reportedCostUsd: number; usageLimitHits: number };
  /** Wall-clock segments during which the engine was actually running. */
  segments: Array<{ start: string; end?: string }>;
  planNotes: string[];
  setupDone?: boolean;
  resumeCount: number;
  finishedAt?: string;
  /** Result of comparing the user's checkout with the snapshot taken at the start. */
  originalCheckout?: { untouched: boolean; detail: string };
  toolVersion: string;
}

export interface SessionEvent {
  at: string;
  type: string;
  message: string;
  requirementId?: string;
  data?: Record<string, unknown>;
}

export const TERMINAL_STATUSES: readonly RequirementStatus[] = ['verified', 'partially_verified', 'blocked', 'failed', 'deferred'];
