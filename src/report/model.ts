import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import { activeMs } from '../core/engine.js';
import * as git from '../core/git.js';
import { type LedgerSummary, summarize } from '../core/ledger.js';
import type { CheckRun, Finding, Requirement, ReviewRecord, Session } from '../core/types.js';
import { packageVersion, toPosix } from '../util/fs.js';
import { redact } from '../util/redact.js';
import { nowIso } from '../util/time.js';

export type Tone = 'ok' | 'warn' | 'bad' | 'info';

export interface CheckComparison {
  name: string;
  command: string;
  before: string;
  after: string;
  beforePassed: boolean | undefined;
  afterPassed: boolean | undefined;
  tone: Tone;
}

export interface RequirementDiff {
  requirementId: string;
  diff: string;
  truncated: boolean;
}

/** One check that caught a rejected "done" claim: failing evidence or an integrity finding recorded during that attempt. */
export interface RejectionCause {
  kind: 'evidence' | 'finding';
  summary: string;
  command?: string;
  /** Relative to the session directory, as recorded. */
  logFile?: string;
  rule?: string;
  detail?: string;
}

/** An attempt where the agent reported the requirement complete and the engine's evidence said otherwise. */
export interface RejectedAttempt {
  requirementId: string;
  requirementTitle: string;
  attempt: number;
  /** What the agent said it had done, as it reported it. */
  claim: string;
  outcome: 'verification_failed' | 'integrity_rejected' | 'no_changes' | 'stuck';
  caughtBy: RejectionCause[];
  /** The requirement's status when the report was written. */
  finalStatus: Requirement['status'];
}

/** Everything a report shows. Every number here is computed from recorded session state. */
export interface ReportModel {
  generatedAt: string;
  toolVersion: string;
  sessionId: string;
  repoName: string;
  request: string;
  greetingName?: string;
  mode: Session['mode'];
  status: Session['status'];
  pauseReason?: string;
  pauseDetail?: string;
  verdict: { label: string; tone: Tone; sentence: string };
  provider: Session['provider'];
  startedAt?: string;
  finishedAt?: string;
  deadline?: string;
  productiveMs: number;
  resumeCount: number;
  ledger: LedgerSummary;
  requirements: Requirement[];
  checks: CheckComparison[];
  tests: {
    measured: boolean;
    passedBefore?: number;
    passedAfter?: number;
    failedBefore?: number;
    failedAfter?: number;
    skippedAfter?: number;
    /** Net change in the number of tests the runner reported. */
    netNewTests?: number;
    preExistingFailures: string[];
    newFailures: string[];
  };
  files: git.ChangedFile[];
  linesAdded: number;
  linesDeleted: number;
  commits: Array<{ commit: string; subject: string }>;
  branch?: string;
  baseBranch: string;
  baseCommit: string;
  headCommit?: string;
  worktreePath?: string;
  openFindings: Finding[];
  handledFindings: Finding[];
  criticalIssues: number;
  /** Attempts where the agent said "complete" and the engine's evidence said otherwise. */
  rejectedClaims: number;
  /** The same attempts, each with the requirement, the claim and the recorded checks that caught it. */
  rejectedAttempts: RejectedAttempt[];
  attemptsTotal: number;
  reviews: ReviewRecord[];
  reviewRan: boolean;
  decisions: string[];
  nextActions: string[];
  reproduce: string[];
  limitations: string[];
  notes: string[];
  originalCheckout?: Session['originalCheckout'];
  usage: Session['usage'];
  diffs: RequirementDiff[];
  reportDir: string;
}

function describe(run: CheckRun | undefined): string {
  if (!run) return 'not run';
  if (run.unavailable) return 'could not run';
  if (run.timedOut) return 'timed out';
  if (run.tests) {
    const t = run.tests;
    return `${t.passed} passed, ${t.failed} failed${t.skipped ? `, ${t.skipped} skipped` : ''}`;
  }
  return run.passed ? 'passed' : `failed (exit ${run.exitCode})`;
}

function verdictFor(session: Session, ledger: LedgerSummary, criticalIssues: number): ReportModel['verdict'] {
  if (session.status === 'planned') return { label: 'PLAN READY', tone: 'info', sentence: 'The plan is ready. Nothing in your application was modified.' };
  if (session.status === 'running') return { label: 'IN PROGRESS', tone: 'info', sentence: 'The session is still running.' };
  if (session.status === 'stopped') return { label: 'STOPPED', tone: 'warn', sentence: session.pauseDetail ?? 'The session was stopped.' };
  if (session.status === 'paused' || session.status === 'failed') {
    return { label: 'PAUSED', tone: 'warn', sentence: session.pauseDetail ?? 'The session paused before finishing.' };
  }
  const done = ledger.verified + ledger.partiallyVerified;
  if (ledger.total > 0 && done === 0) {
    return { label: 'NOT COMPLETED', tone: 'bad', sentence: 'No requirement could be verified. Nothing is ready to merge.' };
  }
  const mustOpen = session.requirements.some((r) => r.priority === 'must' && r.status !== 'verified');
  if (criticalIssues === 0 && !mustOpen && ledger.blocked + ledger.failed + ledger.partiallyVerified + ledger.implemented + ledger.deferred + ledger.pending === 0) {
    return { label: 'READY FOR REVIEW', tone: 'ok', sentence: 'Every requirement was verified by checks the engine ran itself.' };
  }
  return { label: 'NEEDS ATTENTION', tone: 'warn', sentence: `${ledger.verified} of ${ledger.total} requirements are verified. The rest need you.` };
}

const REJECTED = new Set(['verification_failed', 'integrity_rejected', 'no_changes', 'stuck']);

/**
 * Pairs every rejected "complete" claim with what caught it: failing evidence and non-informational
 * findings recorded for that requirement between the attempt's start and end. Nothing is inferred
 * beyond those recorded timestamps.
 */
function rejectedAttemptsOf(session: Session): RejectedAttempt[] {
  const out: RejectedAttempt[] = [];
  for (const a of session.attempts) {
    if (a.claim !== 'complete' || !a.outcome || !REJECTED.has(a.outcome)) continue;
    const req = session.requirements.find((r) => r.id === a.requirementId);
    const start = Date.parse(a.startedAt);
    const end = a.endedAt ? Date.parse(a.endedAt) : Number.POSITIVE_INFINITY;
    const within = (at: string) => {
      const t = Date.parse(at);
      return t >= start && t <= end;
    };
    const caughtBy: RejectionCause[] = [];
    for (const f of session.findings) {
      if (f.requirementId !== a.requirementId || f.severity === 'info' || !within(f.at)) continue;
      caughtBy.push({ kind: 'finding', summary: redact(f.message), rule: f.rule, ...(f.detail ? { detail: redact(f.detail) } : {}) });
    }
    for (const e of req?.evidence ?? []) {
      if (e.passed || !within(e.at)) continue;
      caughtBy.push({ kind: 'evidence', summary: redact(e.summary), ...(e.command ? { command: redact(e.command) } : {}), ...(e.logFile ? { logFile: e.logFile } : {}) });
    }
    out.push({
      requirementId: a.requirementId,
      requirementTitle: req?.title ?? a.requirementId,
      attempt: a.number,
      claim: redact(a.summary ?? 'The agent reported the requirement complete.'),
      outcome: a.outcome as RejectedAttempt['outcome'],
      caughtBy,
      finalStatus: req?.status ?? 'pending',
    });
  }
  return out;
}

/** Why the engine refused a claim, in words. */
export const REJECTION_LABEL: Record<RejectedAttempt['outcome'], string> = {
  verification_failed: 'Verification failed',
  integrity_rejected: 'Integrity check failed',
  no_changes: 'No changes were made',
  stuck: 'Same failure repeated',
};

export async function buildReport(session: Session, reportDir: string): Promise<ReportModel> {
  const ledger = summarize(session.requirements);
  const openFindings = session.findings.filter((f) => f.resolution === 'open' && f.severity !== 'info');
  const handledFindings = session.findings.filter((f) => f.resolution !== 'open' || f.severity === 'info');
  const criticalIssues = openFindings.filter((f) => f.severity === 'critical' || f.severity === 'high').length;

  const ws = session.workspace;
  const hasWorktree = ws !== undefined && existsSync(ws.path);
  const gitDir = hasWorktree ? ws.path : session.repo.root;
  let files: git.ChangedFile[] = [];
  let commits: Array<{ commit: string; subject: string }> = [];
  const diffs: RequirementDiff[] = [];
  if (ws && ws.lastCheckpoint !== session.repo.baseCommit) {
    try {
      files = await git.changedFiles(gitDir, session.repo.baseCommit, ws.lastCheckpoint);
      commits = await git.logOneline(gitDir, session.repo.baseCommit, ws.lastCheckpoint);
      for (const req of session.requirements) {
        if (req.commits.length === 0) continue;
        let text = '';
        for (const commit of req.commits) text += await git.fullDiff(gitDir, `${commit}^`, commit);
        const lines = redact(text).split('\n');
        diffs.push({ requirementId: req.id, diff: lines.slice(0, 400).join('\n'), truncated: lines.length > 400 });
      }
    } catch {
      // The branch may have been deleted after the session; the ledger still stands on its own.
    }
  }

  const checkIds = [...new Set([...session.baseline, ...session.final].map((r) => r.checkId))];
  const checks: CheckComparison[] = checkIds.map((id) => {
    const before = session.baseline.find((r) => r.checkId === id);
    const after = session.final.find((r) => r.checkId === id);
    const tone: Tone = !after ? 'info' : after.passed ? 'ok' : before && !before.passed ? 'warn' : 'bad';
    return {
      name: (after ?? before)?.name ?? id,
      command: (after ?? before)?.command ?? '',
      before: describe(before),
      after: describe(after),
      beforePassed: before?.passed,
      afterPassed: after?.passed,
      tone,
    };
  });

  const sum = (runs: CheckRun[], key: 'passed' | 'failed' | 'skipped' | 'total') => runs.filter((r) => r.tests).reduce((n, r) => n + (r.tests?.[key] ?? 0), 0);
  const measuredBefore = session.baseline.some((r) => r.tests);
  const measuredAfter = session.final.some((r) => r.tests);
  const beforeFailed = new Set(session.baseline.flatMap((r) => r.tests?.failedNames ?? []));
  const afterFailed = session.final.flatMap((r) => r.tests?.failedNames ?? []);
  const tests: ReportModel['tests'] = {
    measured: measuredAfter,
    ...(measuredBefore ? { passedBefore: sum(session.baseline, 'passed'), failedBefore: sum(session.baseline, 'failed') } : {}),
    ...(measuredAfter ? { passedAfter: sum(session.final, 'passed'), failedAfter: sum(session.final, 'failed'), skippedAfter: sum(session.final, 'skipped') } : {}),
    ...(measuredBefore && measuredAfter ? { netNewTests: sum(session.final, 'total') - sum(session.baseline, 'total') } : {}),
    preExistingFailures: measuredAfter ? afterFailed.filter((n) => beforeFailed.has(n)) : [...beforeFailed],
    newFailures: afterFailed.filter((n) => !beforeFailed.has(n)),
  };

  const rejectedAttempts = rejectedAttemptsOf(session);
  const rejectedClaims = rejectedAttempts.length;

  const decisions: string[] = [];
  for (const req of session.requirements) {
    if (req.status === 'blocked') decisions.push(`${req.id} is blocked: ${req.blocker ?? 'no reason recorded'}`);
    for (const spec of req.verification) {
      if (spec.kind === 'manual' && (req.status === 'partially_verified' || req.status === 'implemented')) decisions.push(`${req.id} needs a human check: ${spec.description}`);
    }
  }
  for (const f of openFindings) {
    if (f.severity === 'low') continue;
    decisions.push(`${f.requirementId ? `${f.requirementId}: ` : ''}${f.message}`);
  }

  const criticalOpen = criticalIssues > 0;
  const nextActions: string[] = [];
  // A branch removed by "cbm discard" (or by hand) leaves nothing to review, resume or open a pull request from.
  const branchGone = ws !== undefined && existsSync(session.repo.root) && !(await git.branchExists(session.repo.root, ws.branch));
  const resumable = session.status === 'paused' || session.status === 'stopped';
  if (session.status === 'planned') nextActions.push(`Review the plan, then start it: cbm start --session ${session.id}`);
  if (resumable) nextActions.push(session.pauseReason === 'usage_limit' ? 'When your usage limit has reset, continue: cbm resume' : 'Continue the unfinished work: cbm resume');
  if (criticalOpen) nextActions.push('Look at the open findings first: cbm review');
  if (ledger.blocked > 0) nextActions.push('Resolve what is blocking the blocked requirements, then: cbm resume');
  if (ledger.failed > 0) nextActions.push('For a failed requirement, give a hint and retry: cbm fix <id> "what to do differently"');
  if (ws && commits.length > 0) {
    nextActions.push(`Review the branch: git diff ${session.repo.baseBranch}...${ws.branch}`);
    if (!criticalOpen && session.status === 'completed') nextActions.push('Open a pull request when you are satisfied: cbm pr');
  }
  if (nextActions.length === 0 && session.status === 'completed') nextActions.push('Nothing was changed. Refine the request and try again.');
  if (session.provider.simulated) {
    const keep = nextActions.filter((line) => !line.startsWith('Open a pull request'));
    nextActions.length = 0;
    nextActions.push(
      ...keep,
      'This session used a simulated agent: "cbm resume" only continues it with the same --script file, and its branch is not meant to be merged. Try it on your own project: cbm start "what you want done"',
    );
  }
  if (branchGone) {
    nextActions.length = 0;
    nextActions.push(`Branch ${ws.branch} was discarded, so there is nothing to review or resume. This report and its evidence are kept as a record.`);
    nextActions.push('To try again, start a new session: cbm start "what you want done"');
  }

  // Reports get shared. Paths in them are written relative to the repository, never as absolute local paths.
  const local = (path: string) => toPosix(relative(session.repo.root, path)) || '.';
  const reproduce: string[] = [];
  if (ws && commits.length > 0 && !branchGone) {
    reproduce.push(hasWorktree ? `cd "${local(ws.path)}"` : `git switch ${ws.branch}`);
    for (const check of session.checks) reproduce.push(check.command);
    for (const req of session.requirements) {
      for (const spec of req.verification) {
        if (spec.kind === 'command' && spec.command && !reproduce.includes(spec.command)) reproduce.push(spec.command);
      }
    }
  }

  const limitations: string[] = [];
  if (session.provider.simulated) limitations.push('The agent in this session was simulated (scripted edits). The verification, git operations and report are real.');
  if (session.checks.length === 0) limitations.push('No project checks were detected, so there was no baseline and no regression detection.');
  if (session.checks.length > 0 && !measuredAfter && session.final.length > 0) limitations.push('Test counts could not be read from the runner output; pass and fail are based on exit codes only.');
  for (const run of session.baseline) {
    if (run.unavailable) limitations.push(`${run.name} could not run in the worktree (${run.unavailable}). Dependencies may need installing there.`);
  }
  const reviewRan = session.reviews.length > 0;
  if (!reviewRan && session.config.review.enabled && commits.length > 0) limitations.push('The independent review did not run for this session.');
  if (!session.config.review.enabled) limitations.push('Independent review was turned off in the configuration.');
  if (session.requirements.some((r) => r.status === 'verified')) {
    limitations.push(
      '"Verified" means the acceptance checks passed when the engine ran them and nothing regressed. It does not prove the checks themselves are complete; read the diff before merging.',
    );
  }
  limitations.push('The worktree isolates your files from the session; it is not a security sandbox for the commands that were run.');

  const first = session.segments[0]?.start;
  return {
    generatedAt: nowIso(),
    toolVersion: packageVersion(),
    sessionId: session.id,
    repoName: session.repo.name,
    request: redact(session.request),
    ...(session.config.report.greetingName ? { greetingName: session.config.report.greetingName } : {}),
    mode: session.mode,
    status: session.status,
    ...(session.pauseReason ? { pauseReason: session.pauseReason } : {}),
    ...(session.pauseDetail ? { pauseDetail: session.pauseDetail } : {}),
    verdict: verdictFor(session, ledger, criticalIssues),
    provider: session.provider,
    ...(first ? { startedAt: first } : {}),
    ...(session.finishedAt ? { finishedAt: session.finishedAt } : {}),
    ...(session.deadline ? { deadline: session.deadline } : {}),
    productiveMs: activeMs(session),
    resumeCount: session.resumeCount,
    ledger,
    requirements: session.requirements,
    checks,
    tests,
    files,
    linesAdded: files.reduce((n, f) => n + f.added, 0),
    linesDeleted: files.reduce((n, f) => n + f.deleted, 0),
    commits,
    ...(ws ? { branch: ws.branch, headCommit: ws.lastCheckpoint } : {}),
    ...(hasWorktree ? { worktreePath: local(ws.path) } : {}),
    baseBranch: session.repo.baseBranch,
    baseCommit: session.repo.baseCommit,
    openFindings,
    handledFindings,
    criticalIssues,
    rejectedClaims,
    rejectedAttempts,
    attemptsTotal: session.attempts.filter((a) => a.outcome !== 'interrupted').length,
    reviews: session.reviews,
    reviewRan,
    decisions: [...new Set(decisions)],
    nextActions,
    reproduce,
    limitations,
    notes: session.planNotes,
    ...(session.originalCheckout ? { originalCheckout: session.originalCheckout } : {}),
    usage: session.usage,
    diffs,
    reportDir: local(reportDir),
  };
}

export const STATUS_LABEL: Record<Requirement['status'], string> = {
  pending: 'Pending',
  in_progress: 'In progress',
  implemented: 'Implemented, not verified',
  verified: 'Verified',
  partially_verified: 'Partially verified',
  blocked: 'Blocked',
  failed: 'Failed',
  deferred: 'Deferred',
};

export function statusTone(status: Requirement['status']): Tone {
  if (status === 'verified') return 'ok';
  if (status === 'failed') return 'bad';
  if (status === 'pending' || status === 'in_progress' || status === 'deferred') return 'info';
  return 'warn';
}

/** "Good morning", "Good afternoon" or "Good evening", by the local time the session finished. */
export function greetingFor(model: ReportModel): string {
  const hour = new Date(model.finishedAt ?? model.generatedAt).getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}
