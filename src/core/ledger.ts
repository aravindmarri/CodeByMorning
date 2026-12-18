import { plainLine, redact } from '../util/redact.js';
import { nowIso } from '../util/time.js';
import type { Priority, Requirement, RequirementStatus, VerificationSpec } from './types.js';

export class PlanError extends Error {}

export interface RawPlan {
  requirements: unknown[];
  notes?: unknown;
}

/** Plan text is written by an agent: it is flattened to one printable line and stripped of anything credential-shaped. */
const clean = (value: string): string => redact(plainLine(value));

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? clean(value) : fallback;
}

function texts(value: unknown): string[] {
  if (typeof value === 'string') return clean(value) ? [clean(value)] : [];
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .map(clean)
    .filter((v) => v !== '');
}

function priority(value: unknown): Priority {
  const p = text(value).toLowerCase();
  if (p === 'should' || p === 'medium') return 'should';
  if (p === 'could' || p === 'low' || p === 'nice-to-have') return 'could';
  return 'must';
}

/**
 * Turn a plan (from an agent or a file) into ledger entries. Everything an agent
 * supplies is treated as untrusted input and normalised here.
 */
export function buildLedger(raw: unknown, request: string): { requirements: Requirement[]; notes: string[] } {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as RawPlan).requirements)) {
    throw new PlanError('A plan must be an object with a "requirements" array.');
  }
  const plan = raw as RawPlan;
  if (plan.requirements.length === 0) throw new PlanError('The plan contains no requirements.');
  if (plan.requirements.length > 40) throw new PlanError('The plan has more than 40 requirements. Split the request into smaller sessions.');

  const idMap = new Map<string, string>();
  const drafts = plan.requirements.map((item, index) => {
    if (typeof item !== 'object' || item === null) throw new PlanError(`Requirement ${index + 1} is not an object.`);
    const r = item as Record<string, unknown>;
    const id = `R${index + 1}`;
    const given = text(r.id);
    if (given) idMap.set(given, id);
    idMap.set(id, id);
    const title = text(r.title) || text(r.original).slice(0, 80);
    if (!title) throw new PlanError(`Requirement ${index + 1} has no title.`);
    return { r, id, title };
  });

  const requirements: Requirement[] = drafts.map(({ r, id, title }) => {
    const verification: VerificationSpec[] = [];
    const rawVerification = Array.isArray(r.verification) ? r.verification : [];
    for (const [i, v] of rawVerification.entries()) {
      const vid = `${id}.V${i + 1}`;
      if (typeof v === 'string') {
        verification.push({ id: vid, kind: 'manual', description: clean(v) });
      } else if (typeof v === 'object' && v !== null) {
        const spec = v as Record<string, unknown>;
        const command = text(spec.command);
        const description = text(spec.description) || command || 'Verification step';
        verification.push(command ? { id: vid, kind: 'command', description, command } : { id: vid, kind: 'manual', description });
      }
    }
    return {
      id,
      title: title.slice(0, 160),
      original: text(r.original) || request,
      acceptance: texts(r.acceptance),
      priority: priority(r.priority),
      dependsOn: [
        ...new Set(
          texts(r.dependsOn)
            .map((d) => idMap.get(d))
            .filter((d): d is string => d !== undefined && d !== id),
        ),
      ],
      status: 'pending',
      files: texts(r.files),
      verification,
      evidence: [],
      risk: text(r.risk),
      attempts: 0,
      commits: [],
      changedFiles: [],
      history: [{ at: nowIso(), status: 'pending', reason: 'Added to the ledger from the plan.' }],
    };
  });

  assertNoCycles(requirements);
  return { requirements, notes: texts(plan.notes) };
}

function assertNoCycles(requirements: Requirement[]): void {
  const byId = new Map(requirements.map((r) => [r.id, r]));
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') throw new PlanError(`The plan has a dependency cycle: ${[...trail, id].join(' -> ')}`);
    state.set(id, 'visiting');
    for (const dep of byId.get(id)?.dependsOn ?? []) visit(dep, [...trail, id]);
    state.set(id, 'done');
  };
  for (const r of requirements) visit(r.id, []);
}

export function setStatus(requirement: Requirement, status: RequirementStatus, reason: string): void {
  if (requirement.status === status) {
    const last = requirement.history[requirement.history.length - 1];
    if (last && last.reason === reason) return;
  }
  requirement.status = status;
  requirement.history.push({ at: nowIso(), status, reason });
}

/** Statuses whose work is committed on the session branch, so dependents can build on it. */
const DONE: RequirementStatus[] = ['verified', 'partially_verified', 'implemented'];
const DEAD: RequirementStatus[] = ['blocked', 'failed', 'deferred'];

/**
 * The next requirement whose dependencies are satisfied, in priority then plan order.
 * `implemented` is an end state for a run: the work is committed and only a human can confirm it.
 */
export function nextRunnable(requirements: Requirement[]): Requirement | undefined {
  const byId = new Map(requirements.map((r) => [r.id, r]));
  const order: Priority[] = ['must', 'should', 'could'];
  const candidates = requirements.filter((r) => (r.status === 'pending' || r.status === 'in_progress') && r.dependsOn.every((d) => DONE.includes(byId.get(d)?.status ?? 'pending')));
  candidates.sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority));
  return candidates[0];
}

/** Mark requirements that can no longer run because something they depend on did not succeed. */
export function deferBlockedDependents(requirements: Requirement[]): Requirement[] {
  const byId = new Map(requirements.map((r) => [r.id, r]));
  const deferred: Requirement[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of requirements) {
      if (r.status !== 'pending') continue;
      const dead = r.dependsOn.find((d) => DEAD.includes(byId.get(d)?.status ?? 'pending'));
      if (dead) {
        setStatus(r, 'deferred', `Depends on ${dead}, which did not complete.`);
        deferred.push(r);
        changed = true;
      }
    }
  }
  return deferred;
}

export interface LedgerSummary {
  total: number;
  verified: number;
  partiallyVerified: number;
  implemented: number;
  blocked: number;
  failed: number;
  deferred: number;
  pending: number;
}

export function summarize(requirements: Requirement[]): LedgerSummary {
  const count = (...statuses: RequirementStatus[]) => requirements.filter((r) => statuses.includes(r.status)).length;
  return {
    total: requirements.length,
    verified: count('verified'),
    partiallyVerified: count('partially_verified'),
    implemented: count('implemented'),
    blocked: count('blocked'),
    failed: count('failed'),
    deferred: count('deferred'),
    pending: count('pending', 'in_progress'),
  };
}
