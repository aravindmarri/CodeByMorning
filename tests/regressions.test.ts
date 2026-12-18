import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareWithBaseline } from '../src/core/checks.js';
import { activeMs } from '../src/core/engine.js';
import * as git from '../src/core/git.js';
import { nextRunnable } from '../src/core/ledger.js';
import { SessionError, SessionStore, closeOpenSegments } from '../src/core/session.js';
import type { CheckRun, Requirement, Session } from '../src/core/types.js';
import type { ScriptedProvider } from '../src/providers/scripted.js';
import type { ImplementInput, Provider, ProviderContext } from '../src/providers/types.js';
import { MUL_GOOD, SUB_GOOD, byId, good, harness, makePlainRepo, makeRepo, requirement, sh } from './helpers.js';

const onePlan = { requirements: [requirement('R1', 'sub')] };
const twoPlan = { requirements: [requirement('R1', 'sub'), requirement('R2', 'mul')] };
const MUL_BAD = good('mul', '(a, b) => a + b', 'mul(3, 2)', '6');

/** Wraps a provider so a test can act as the agent would after it has made its edits. */
function afterImplement(inner: ScriptedProvider, then: (input: ImplementInput, ctx: ProviderContext) => Promise<void>): Provider {
  return {
    name: inner.name,
    simulated: true,
    health: () => inner.health(),
    plan: (...args) => inner.plan(...args),
    review: (...args) => inner.review(...args),
    implement: async (ctx, input) => {
      const result = await inner.implement(ctx, input);
      await then(input, ctx);
      return result;
    },
  };
}

const run = (overrides: Partial<CheckRun>): CheckRun => ({
  checkId: 'test',
  name: 'Tests',
  kind: 'test',
  command: 'npm test',
  phase: 'attempt',
  at: new Date().toISOString(),
  exitCode: 1,
  passed: false,
  timedOut: false,
  durationMs: 1,
  ...overrides,
});
const counted = (passed: number, failedNames: string[]) => ({ passed, failed: failedNames.length, skipped: 0, total: passed + failedNames.length, failedNames });

test('an agent that commits by itself still ends with one engine checkpoint that later failures cannot erase', async () => {
  const h = await harness({ plan: twoPlan, script: { steps: { R1: [{ files: SUB_GOOD }], R2: [{ files: MUL_BAD }] } } });
  const committing = afterImplement(h.provider, async (input, ctx) => {
    if (input.requirement.id !== 'R1') return;
    await sh(ctx.cwd, 'git', ['add', '-A']);
    await sh(ctx.cwd, 'git', ['commit', '-q', '-m', 'agent commit']);
  });
  const done = await h.run({ provider: committing });
  const cwd = done.workspace?.path as string;
  assert.equal(byId(done, 'R1').status, 'verified');
  assert.equal(byId(done, 'R1').commits.length, 1);
  assert.equal(byId(done, 'R2').status, 'failed');
  assert.equal(await sh(cwd, 'git', ['rev-parse', 'HEAD']), done.workspace?.lastCheckpoint);
  assert.equal(await sh(cwd, 'git', ['rev-list', '--count', `${done.repo.baseCommit}..HEAD`]), '1');
  assert.match(await sh(cwd, 'git', ['log', '-1', '--format=%s']), /^Implement R1/);
  assert.ok(existsSync(join(cwd, 'src/sub.js')), 'verified work must still be on the branch');
  assert.ok(done.findings.some((f) => f.rule === 'agent-moved-head' && f.requirementId === 'R1'));
  assert.ok(done.final.length > 0, 'final verification must run when work was checkpointed');
});

test('an agent that switches branch is put back on the session branch with its work kept', async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  const wandering = afterImplement(h.provider, async (_input, ctx) => {
    await sh(ctx.cwd, 'git', ['checkout', '-q', '-b', 'elsewhere']);
    await sh(ctx.cwd, 'git', ['add', '-A']);
    await sh(ctx.cwd, 'git', ['commit', '-q', '-m', 'agent commit elsewhere']);
  });
  const done = await h.run({ provider: wandering });
  const cwd = done.workspace?.path as string;
  assert.equal(byId(done, 'R1').status, 'verified');
  assert.equal(await sh(cwd, 'git', ['rev-parse', '--abbrev-ref', 'HEAD']), done.workspace?.branch);
  assert.equal(await sh(cwd, 'git', ['rev-parse', 'HEAD']), done.workspace?.lastCheckpoint);
  assert.deepEqual(byId(done, 'R1').commits, [done.workspace?.lastCheckpoint]);
});

test('with no project checks, committed work without an automated check is attempted once and left as implemented', async () => {
  const root = await makePlainRepo({ 'notes.txt': 'hello\n' });
  const plan = {
    requirements: [
      { id: 'R1', title: 'Extend the notes', verification: ['Read the notes'] },
      { id: 'R2', title: 'Add a second note', dependsOn: ['R1'], verification: ['Read the second note'] },
    ],
  };
  const h = await harness({ root, plan, script: { steps: { R1: [{ files: { 'notes.txt': 'hello world\n' } }], R2: [{ files: { 'more.txt': 'more\n' } }] } } });
  const done = await h.run();
  assert.equal(done.checks.length, 0);
  assert.equal(done.status, 'completed');
  for (const id of ['R1', 'R2']) {
    assert.equal(byId(done, id).status, 'implemented');
    assert.equal(byId(done, id).attempts, 1);
    assert.equal(byId(done, id).commits.length, 1);
  }
  assert.deepEqual(
    h.provider.calls.filter((c) => c.kind === 'implement').map((c) => c.requirementId),
    ['R1', 'R2'],
  );
});

test('an implemented requirement is not runnable again but satisfies its dependents', () => {
  const req = (id: string, status: Requirement['status'], dependsOn: string[] = []) => ({ id, status, dependsOn, priority: 'must' }) as unknown as Requirement;
  assert.equal(nextRunnable([req('R1', 'implemented')]), undefined);
  assert.equal(nextRunnable([req('R1', 'implemented'), req('R2', 'pending', ['R1'])])?.id, 'R2');
});

test('a segment left open by a killed run stops counting at the last save', () => {
  const start = Date.now() - 8 * 3_600_000;
  const session = { updatedAt: new Date(start + 5 * 60_000).toISOString(), segments: [{ start: new Date(start).toISOString() }] } as unknown as Session;
  assert.equal(closeOpenSegments(session), true);
  assert.equal(activeMs(session), 5 * 60_000);
  assert.equal(closeOpenSegments(session), false);
});

test("loading a session closes a dead run's open segment, but not a live engine's", async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  const { session } = h.store.load();
  session.segments.push({ start: new Date(Date.now() - 1000).toISOString() });
  h.store.save(session);

  const live = new SessionStore(h.root, h.store.id);
  live.acquireLock();
  try {
    assert.equal(new SessionStore(h.root, h.store.id).load().session.segments[0]?.end, undefined, 'a running engine owns its open segment');
  } finally {
    live.releaseLock();
  }
  const closed = h.store.load().session.segments[0];
  assert.ok(closed?.end, 'with no engine running the segment must be closed');
  assert.ok(Date.parse(closed.end as string) >= Date.parse(closed.start));

  const done = await h.run();
  assert.equal(done.status, 'completed');
  assert.ok(done.segments.every((s) => s.end));
  assert.ok(activeMs(done) < 10 * 60_000);
});

test('a correction interrupted by a usage limit keeps the checkpointed requirement and the rejection', async () => {
  const h = await harness({
    plan: onePlan,
    script: {
      steps: { R1: [{ files: SUB_GOOD }, { fail: 'usage_limit' }] },
      reviews: [{ verdicts: [{ requirementId: 'R1', verdict: 'reject', reason: 'An edge case is missing.' }] }],
    },
  });
  const paused = await h.run();
  assert.equal(paused.status, 'paused');
  assert.equal(paused.pauseReason, 'usage_limit');
  assert.equal(byId(paused, 'R1').status, 'partially_verified');
  assert.equal(byId(paused, 'R1').commits.length, 1);
  assert.ok(paused.findings.some((f) => f.rule === 'review-rejected' && f.requirementId === 'R1' && f.resolution === 'open'));

  const calls = h.provider.calls.filter((c) => c.kind === 'implement').length;
  const done = await h.run();
  assert.equal(done.status, 'completed');
  assert.equal(byId(done, 'R1').status, 'partially_verified');
  assert.equal(byId(done, 'R1').commits.length, 1);
  assert.equal(h.provider.calls.filter((c) => c.kind === 'implement').length, calls, 'checkpointed work must not be implemented again');
});

test('a correction interrupted by a stop request keeps the checkpointed requirement', async () => {
  const h = await harness({
    plan: onePlan,
    script: { steps: { R1: [{ files: SUB_GOOD }] }, reviews: [{ verdicts: [{ requirementId: 'R1', verdict: 'reject', reason: 'An edge case is missing.' }] }] },
  });
  const stopping = afterImplement(h.provider, async (input) => {
    if (input.purpose === 'correct') h.store.requestStop();
  });
  const stopped = await h.run({ provider: stopping });
  assert.equal(stopped.status, 'stopped');
  assert.equal(byId(stopped, 'R1').status, 'partially_verified');
  assert.equal(byId(stopped, 'R1').commits.length, 1);
});

test('an already failing check that stops reporting results counts as a regression', () => {
  const baseline = [run({ tests: counted(99, ['old failure']) })];
  for (const later of [run({}), run({ timedOut: true, exitCode: null }), run({ unavailable: 'npm: command not found', exitCode: 127 })]) {
    const regressions = compareWithBaseline(baseline, [later]);
    assert.equal(regressions.length, 1);
    assert.equal(regressions[0]?.kind, 'new-failures');
    assert.match(regressions[0]?.detail ?? '', /already failing/);
  }
  assert.deepEqual(compareWithBaseline(baseline, [run({ tests: counted(99, ['old failure']) })]), []);
  assert.deepEqual(compareWithBaseline([run({ timedOut: true, exitCode: null })], [run({ timedOut: true, exitCode: null })]), []);
  assert.equal(compareWithBaseline(baseline, [run({ tests: counted(98, ['old failure', 'new failure']) })])[0]?.newFailures[0], 'new failure');
});

test('a check that was failing without readable results caps a requirement at partially verified', async () => {
  const h = await harness({
    plan: onePlan,
    script: { steps: { R1: [{ files: SUB_GOOD }] } },
    config: { checks: [{ id: 'lint', name: 'Lint', kind: 'lint', command: 'node -e "process.exit(1)"' }] },
  });
  const done = await h.run();
  assert.equal(done.baseline[0]?.passed, false);
  assert.equal(done.baseline[0]?.tests, undefined);
  assert.equal(byId(done, 'R1').status, 'partially_verified');
  assert.match(byId(done, 'R1').history.at(-1)?.reason ?? '', /Lint was already failing before the session without readable test results/);
  assert.ok(byId(done, 'R1').evidence.some((e) => e.kind === 'regression' && /cannot be compared/.test(e.summary)));
});

test('a usage limit whose reset time has passed is backed off, then pauses instead of retrying forever', async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ fail: 'usage_limit', resetInMs: -120_000 }] } } });
  let clock = Date.now();
  const sleeps: number[] = [];
  const paused = await h.run({
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      sleeps.push(ms);
    },
  });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.pauseReason, 'usage_limit');
  assert.equal(paused.usage.providerCalls, 4);
  assert.equal(paused.usage.usageLimitHits, 4);
  assert.equal(byId(paused, 'R1').attempts, 0);
  assert.equal(
    sleeps.reduce((a, b) => a + b, 0),
    3 * 60_000,
    'each retry waits at least a minute',
  );
});

test('a verified requirement the reviewer never looked at is noted', async () => {
  const skipped = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] }, reviews: [{ verdicts: [] }] } });
  const unreviewed = await skipped.run();
  assert.equal(byId(unreviewed, 'R1').status, 'verified');
  assert.ok(unreviewed.planNotes.some((n) => /independent review did not cover the latest commit of R1/.test(n)));

  const reviewed = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  assert.ok(!(await reviewed.run()).planNotes.some((n) => /did not cover/.test(n)));
});

test('a renamed file counts only the lines that changed in it', async () => {
  const root = await makeRepo({ 'big.txt': `${Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n')}\n` });
  const base = await sh(root, 'git', ['rev-parse', 'HEAD']);
  renameSync(join(root, 'big.txt'), join(root, 'large.txt'));
  writeFileSync(join(root, 'src/add.js'), 'export const add = (a, b) => a + b;\n// note\n');
  await sh(root, 'git', ['add', '-A']);
  const files = await git.changedFiles(root, base);
  assert.deepEqual(
    files.find((f) => f.path === 'large.txt'),
    { path: 'large.txt', status: 'R', oldPath: 'big.txt', added: 0, deleted: 0 },
  );
  assert.deepEqual(
    files.find((f) => f.path === 'src/add.js'),
    { path: 'src/add.js', status: 'M', added: 1, deleted: 0 },
  );
});

test('a stale lock is taken over, a lock still being written is not', async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  writeFileSync(h.store.lockFile, JSON.stringify({ pid: 99999999, host: hostname(), at: 'then' }));
  h.store.acquireLock();
  assert.equal(h.store.lockHolder()?.pid, process.pid);
  assert.equal(existsSync(`${h.store.lockFile}.takeover`), false);
  h.store.releaseLock();

  writeFileSync(h.store.lockFile, '');
  assert.throws(
    () => new SessionStore(h.root, h.store.id).acquireLock(),
    (err: unknown) => err instanceof SessionError && /Could not take the lock/.test(err.message),
  );
  assert.ok(existsSync(h.store.lockFile), 'a lock another engine is still writing must be left alone');
});

test('a stop requested while the engine is starting is honoured', async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  h.store.requestStop();
  const load = h.store.load.bind(h.store);
  let leftover: boolean | undefined;
  h.store.load = () => {
    leftover = h.store.stopRequested();
    h.store.requestStop();
    return load();
  };
  const stopped = await h.run();
  assert.equal(leftover, false, 'a request left over from an earlier run is dropped when the lock is taken');
  assert.equal(stopped.status, 'stopped');
  assert.equal(h.provider.calls.filter((c) => c.kind === 'implement').length, 0);
});

test('paths are compared in their canonical form', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cbm-test-'));
  assert.equal(git.realPath(join(dir, 'missing', 'child')), join(git.realPath(dir), 'missing', 'child'));

  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  const done = await h.run();
  assert.equal(await git.repoRoot(h.root), git.realPath(h.root));
  assert.equal(await git.mainRepoRoot(done.workspace?.path as string), git.realPath(h.root));
  const worktrees = await git.listWorktrees(h.root);
  assert.ok(worktrees.some((w) => w.path === done.workspace?.path && w.branch === done.workspace?.branch));
});

test('an untouched session branch raises no branch finding', async () => {
  const h = await harness({ plan: twoPlan, script: { steps: { R1: [{ files: SUB_GOOD }], R2: [{ files: MUL_GOOD }] } } });
  const done = await h.run();
  assert.deepEqual(
    done.requirements.map((r) => r.status),
    ['verified', 'verified'],
  );
  assert.equal(done.findings.filter((f) => f.rule === 'agent-moved-head').length, 0);
});
