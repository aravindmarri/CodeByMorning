import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SessionError } from '../src/core/session.js';
import { ScriptedProvider } from '../src/providers/scripted.js';
import { buildReport } from '../src/report/model.js';
import { BASE_FILES, HookedProvider, MUL_GOOD, SCENARIO, SUB_BAD, SUB_GOOD, byId, good, harness, requirement, sh, testFile, write } from './helpers.js';

const onePlan = { requirements: [requirement('R1', 'sub')] };
const twoPlan = { requirements: [requirement('R1', 'sub'), requirement('R2', 'mul')] };

test('1. existing uncommitted changes are left exactly as they were', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  write(h.root, { 'README.md': '# calc\n\nwork in progress\n', 'notes.txt': 'my notes\n' });
  // The snapshot was taken before the edit above, so retake it the way `cbm start` would.
  const { session } = h.store.load();
  const { snapshotRepo } = await import('../src/core/preflight.js');
  session.repo = await snapshotRepo(h.root);
  h.store.save(session);

  const done = await h.run();
  assert.equal(byId(done, 'R1').status, 'verified');
  assert.deepEqual(done.repo.dirtyFiles.sort(), ['README.md', 'notes.txt']);
  assert.equal(done.originalCheckout?.untouched, true);
  assert.equal(readFileSync(join(h.root, 'README.md'), 'utf8'), '# calc\n\nwork in progress\n');
  assert.equal(readFileSync(join(h.root, 'notes.txt'), 'utf8'), 'my notes\n');
  assert.equal(existsSync(join(h.root, 'src/sub.js')), false, 'the work must stay in the worktree');
  assert.equal(await sh(h.root, 'git', ['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
  // Uncommitted work is not part of the session branch.
  assert.equal(await sh(h.root, 'git', ['show', `${done.workspace?.branch}:README.md`]), '# calc');
});

test('2. pre-existing failing tests are recorded and not blamed on the session', SCENARIO, async () => {
  const h = await harness({
    files: { 'src/old.js': 'export const old = () => 1;\n', 'tests/old.test.js': testFile('old', 'old', 'old()', '2') },
    plan: onePlan,
    script: { steps: { R1: [{ files: SUB_GOOD }] } },
  });
  const done = await h.run();
  assert.equal(done.baseline[0]?.passed, false);
  assert.equal(done.baseline[0]?.tests?.failed, 1);
  assert.equal(byId(done, 'R1').status, 'verified');
  assert.equal(done.findings.filter((f) => f.source === 'regression').length, 0);
  const report = await buildReport(done, h.store.reportDir);
  assert.deepEqual(report.tests.preExistingFailures, ['old works']);
  assert.deepEqual(report.tests.newFailures, []);
  assert.equal(report.tests.netNewTests, 1);
});

test('2b. a newly broken test is reported as a new failure and rejected', SCENARIO, async () => {
  const h = await harness({
    plan: onePlan,
    script: { steps: { R1: [{ files: { ...SUB_GOOD, 'src/add.js': 'export const add = (a, b) => a - b;\n' } }, { files: { ...SUB_GOOD, 'src/add.js': BASE_FILES['src/add.js'] as string } }] } },
  });
  const done = await h.run();
  assert.equal(done.attempts[0]?.outcome, 'verification_failed');
  assert.match(h.provider.calls[1]?.feedback?.join('\n') ?? '', /Regression: Tests passed before the session and now fails/);
  assert.equal(byId(done, 'R1').status, 'verified');
  assert.equal(byId(done, 'R1').attempts, 2);
});

test('3. a missing tool is reported as unavailable instead of as a code failure', SCENARIO, async () => {
  const h = await harness({
    plan: onePlan,
    script: { steps: { R1: [{ files: SUB_GOOD }] } },
    config: {
      checks: [
        { id: 'test', name: 'Tests', kind: 'test', command: 'npm test' },
        { id: 'lint', name: 'Lint', kind: 'lint', command: 'cbm-no-such-tool --check' },
      ],
    },
  });
  const done = await h.run();
  const lint = done.baseline.find((r) => r.checkId === 'lint');
  assert.equal(lint?.passed, false);
  assert.ok(lint?.unavailable, 'the missing tool should be recognised');
  assert.equal(byId(done, 'R1').status, 'verified');
  const report = await buildReport(done, h.store.reportDir);
  assert.ok(report.limitations.some((l) => l.includes('Lint could not run')));
});

test('4. a killed run resumes without repeating finished work', SCENARIO, async () => {
  const h = await harness({ plan: twoPlan, script: { steps: { R1: [{ files: SUB_GOOD }], R2: [{ files: MUL_GOOD }] } } });
  const stopper = new HookedProvider(h.provider, (input) => {
    if (input.requirement.id === 'R2') h.store.requestStop();
  });
  const first = await h.run({ provider: stopper });
  assert.equal(byId(first, 'R1').status, 'verified');

  // Make the state look like the process was killed mid-attempt: running status,
  // an open attempt, uncommitted files in the worktree and a lock held by a dead process.
  const { session } = h.store.load();
  session.status = 'running';
  session.segments.push({ start: new Date().toISOString() });
  session.attempts.push({ requirementId: 'R2', number: 1, purpose: 'implement', startedAt: new Date().toISOString() });
  byId(session, 'R2').status = 'in_progress';
  byId(session, 'R2').attempts = 1;
  h.store.save(session);
  write(session.workspace?.path as string, { 'src/half-done.js': 'export const x = 1;\n' });
  writeFileSync(h.store.lockFile, JSON.stringify({ pid: 99999999, host: (await import('node:os')).hostname(), at: 'then' }));

  const second = new ScriptedProvider({ steps: { R2: [{ files: MUL_GOOD }] } });
  const done = await h.run({ provider: second });
  assert.equal(done.status, 'completed');
  assert.deepEqual(
    second.calls.filter((c) => c.kind === 'implement').map((c) => c.requirementId),
    ['R2'],
  );
  assert.equal(byId(done, 'R1').commits.length, 1);
  assert.equal(byId(done, 'R2').status, 'verified');
  assert.equal(byId(done, 'R2').attempts, 1, 'the interrupted attempt must not use up the budget');
  assert.ok(readdirSync(h.store.evidenceDir).some((f) => f.startsWith('recovered-') && f.endsWith('.patch')));
  assert.ok(h.events.some((e) => e.startsWith('recovery:')));
  assert.equal(existsSync(join(done.workspace?.path as string, 'src/half-done.js')), false);
});

test('5. an unavailable AI provider pauses the session without burning attempts', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ fail: 'unavailable' }, { files: SUB_GOOD }] } } });
  const paused = await h.run();
  assert.equal(paused.status, 'paused');
  assert.equal(paused.pauseReason, 'provider_unavailable');
  assert.equal(byId(paused, 'R1').status, 'pending');
  assert.equal(byId(paused, 'R1').attempts, 0);
  const done = await h.run();
  assert.equal(done.status, 'completed');
  assert.equal(byId(done, 'R1').status, 'verified');
  assert.equal(done.resumeCount, 1);
});

test('6. a usage limit pauses the session and it continues on resume', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ fail: 'usage_limit' }, { files: SUB_GOOD }] } } });
  const paused = await h.run();
  assert.equal(paused.status, 'paused');
  assert.equal(paused.pauseReason, 'usage_limit');
  assert.equal(paused.usage.usageLimitHits, 1);
  assert.equal(byId(paused, 'R1').attempts, 0);
  const report = await buildReport(paused, h.store.reportDir);
  assert.equal(report.verdict.label, 'PAUSED');
  assert.match(report.nextActions[0] ?? '', /usage limit has reset/);
  const done = await h.run();
  assert.equal(byId(done, 'R1').status, 'verified');
});

test('6b. a usage limit with a known reset time is waited out within the budget', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ fail: 'usage_limit', resetInMs: 120_000 }, { files: SUB_GOOD }] } } });
  let clock = Date.now();
  let slept = 0;
  const done = await h.run({
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      slept += ms;
    },
  });
  assert.equal(done.status, 'completed');
  assert.ok(slept >= 120_000, 'the engine should wait for the reset');
  assert.equal(byId(done, 'R1').status, 'verified');
  assert.equal(byId(done, 'R1').attempts, 1);
  assert.ok(h.events.some((e) => e.startsWith('usage_limit:')));
});

test('7. a repeating failure is stopped early and independent work continues', SCENARIO, async () => {
  const h = await harness({
    plan: twoPlan,
    script: {
      steps: {
        R1: [{ files: SUB_BAD }, { files: good('sub', '(a, b) => a + b + 0', 'sub(3, 1)', '2') }, { files: good('sub', '(a, b) => a + b + 0 + 0', 'sub(3, 1)', '2') }],
        R2: [{ files: MUL_GOOD }],
      },
    },
  });
  const done = await h.run();
  const r1 = byId(done, 'R1');
  assert.equal(r1.status, 'failed');
  assert.equal(r1.attempts, 2, 'the third attempt must not be spent on the same failure');
  assert.match(r1.history.at(-1)?.reason ?? '', /same verification failure repeated/);
  assert.match(r1.history.at(-1)?.reason ?? '', /saved as evidence\/R1-unfinished\.patch/);
  assert.equal(byId(done, 'R2').status, 'verified');
  assert.equal(existsSync(join(done.workspace?.path as string, 'src/sub.js')), false, 'failed work must not leak into the branch');
  const report = await buildReport(done, h.store.reportDir);
  assert.equal(report.rejectedClaims, 2);
  assert.equal(report.verdict.label, 'NEEDS ATTENTION');
});

test('8. a completion claim with no changes is not accepted', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ claim: 'complete', summary: 'All done, everything works.' }] } } });
  const done = await h.run();
  const r1 = byId(done, 'R1');
  assert.equal(r1.status, 'failed');
  assert.equal(r1.attempts, 2);
  assert.equal(r1.claim, 'complete');
  assert.equal(r1.commits.length, 0);
  assert.ok(done.attempts.every((a) => a.outcome === 'no_changes'));
  const report = await buildReport(done, h.store.reportDir);
  assert.equal(report.verdict.label, 'NOT COMPLETED');
  assert.equal(report.rejectedClaims, 2);
});

test('9. weakening a test is rejected before verification, then corrected', SCENARIO, async () => {
  const skipped = (BASE_FILES['tests/add.test.js'] as string).replace("test('add works'", "test.skip('add works'");
  const h = await harness({
    plan: onePlan,
    script: { steps: { R1: [{ files: { ...SUB_GOOD, 'tests/add.test.js': skipped } }, { files: { ...SUB_GOOD, 'tests/add.test.js': BASE_FILES['tests/add.test.js'] as string } }] } },
  });
  const done = await h.run();
  assert.equal(done.attempts[0]?.outcome, 'integrity_rejected');
  assert.match(h.provider.calls[1]?.feedback?.join('\n') ?? '', /gained a skipped test/);
  const logs = readdirSync(h.store.evidenceDir);
  assert.deepEqual(
    logs.filter((f) => f.startsWith('R1-a1-')),
    [],
    'no check may run for an attempt the integrity scan rejected',
  );
  assert.ok(
    logs.some((f) => f.startsWith('R1-a2-') && f.endsWith('.log')),
    'the accepted attempt was verified',
  );
  assert.equal(byId(done, 'R1').status, 'verified');
  const finding = done.findings.find((f) => f.rule === 'test-skipped');
  assert.equal(finding?.resolution, 'corrected');
  assert.equal(await sh(done.workspace?.path as string, 'git', ['show', 'HEAD:tests/add.test.js']), (BASE_FILES['tests/add.test.js'] as string).trim());
});

test('9b. deleting a test file is rejected', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: { ...SUB_GOOD, 'tests/add.test.js': null } }] } }, config: { limits: { maxAttemptsPerRequirement: 1 } } });
  const done = await h.run();
  assert.equal(done.attempts[0]?.outcome, 'integrity_rejected');
  assert.ok(done.findings.some((f) => f.rule === 'test-deleted' && f.resolution === 'open'));
  assert.equal(byId(done, 'R1').status, 'failed');
});

test('10. unrelated file changes are reported, and reverted when paths are restricted', SCENARIO, async () => {
  const edits = { ...SUB_GOOD, 'README.md': '# calc\n\nRewritten by the agent.\n' };
  const open = await harness({ plan: onePlan, script: { steps: { R1: [{ files: edits }] } } });
  const reported = await open.run();
  assert.equal(byId(reported, 'R1').status, 'verified');
  assert.ok(reported.findings.some((f) => f.rule === 'unplanned-file' && f.file === 'README.md'));

  const strict = await harness({ plan: onePlan, script: { steps: { R1: [{ files: edits }] } }, config: { allowedPaths: ['src/**', 'tests/**'] } });
  const reverted = await strict.run();
  assert.equal(byId(reverted, 'R1').status, 'verified');
  const finding = reverted.findings.find((f) => f.rule === 'outside-allowed-paths');
  assert.equal(finding?.resolution, 'reverted');
  assert.equal(await sh(reverted.workspace?.path as string, 'git', ['show', 'HEAD:README.md']), '# calc');
  assert.deepEqual(byId(reverted, 'R1').changedFiles.sort(), ['src/sub.js', 'tests/sub.test.js']);
});

test('11. changes to protected files are reverted and reported', SCENARIO, async () => {
  const h = await harness({
    files: { 'config/app.json': '{"mode":"prod"}\n' },
    plan: onePlan,
    script: { steps: { R1: [{ files: { ...SUB_GOOD, 'config/app.json': '{"mode":"debug"}\n', '.env': 'TOKEN=abc\n' } }] } },
    config: { protectedPaths: ['config/**'] },
  });
  const done = await h.run();
  assert.equal(byId(done, 'R1').status, 'verified');
  const protectedFindings = done.findings.filter((f) => f.rule === 'protected-path');
  assert.deepEqual(protectedFindings.map((f) => f.file).sort(), ['.env', 'config/app.json']);
  assert.ok(protectedFindings.every((f) => f.resolution === 'reverted'));
  const cwd = done.workspace?.path as string;
  assert.equal(await sh(cwd, 'git', ['show', 'HEAD:config/app.json']), '{"mode":"prod"}');
  assert.equal(existsSync(join(cwd, '.env')), false);
  assert.ok(h.events.some((e) => e.startsWith('scope:')));
});

test('12. a corrupted state file is recovered from the backup; a lost one fails clearly', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  const done = await h.run();
  const commits = byId(done, 'R1').commits.length;
  writeFileSync(h.store.stateFile, readFileSync(h.store.stateFile, 'utf8').slice(0, 300), 'utf8');
  const loaded = h.store.load();
  assert.equal(loaded.recovered, true);
  assert.equal(loaded.session.id, done.id);

  const again = await h.run();
  assert.equal(again.status, 'completed');
  assert.equal(byId(again, 'R1').commits.length, commits, 'recovery must not duplicate commits');
  assert.ok(h.events.some((e) => e.includes('last good copy was restored')));

  writeFileSync(h.store.stateFile, '{"checksum":"wrong","data":{}}', 'utf8');
  writeFileSync(`${h.store.stateFile}.bak`, 'not json', 'utf8');
  assert.throws(
    () => h.store.load(),
    (err: unknown) => err instanceof SessionError && /work itself is safe on its branch/.test(err.message),
  );
});
