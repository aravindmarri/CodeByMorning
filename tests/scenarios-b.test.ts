import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SessionError } from '../src/core/session.js';
import { runDemo } from '../src/demo/demo.js';
import { ScriptedProvider } from '../src/providers/scripted.js';
import { buildReport } from '../src/report/model.js';
import { writeReports } from '../src/report/write.js';
import { HookedProvider, MUL_GOOD, SCENARIO, SUB_BAD, SUB_GOOD, byId, good, harness, requirement, sh, track } from './helpers.js';

const onePlan = { requirements: [requirement('R1', 'sub')] };
const twoPlan = { requirements: [requirement('R1', 'sub'), requirement('R2', 'mul')] };
const twoSteps = { R1: [{ files: SUB_GOOD }], R2: [{ files: MUL_GOOD }] };

test('13. an unexpected branch change in the worktree is detected and undone on resume', SCENARIO, async () => {
  const h = await harness({ plan: twoPlan, script: { steps: twoSteps } });
  const stopper = new HookedProvider(h.provider, (input) => {
    if (input.requirement.id === 'R2') h.store.requestStop();
  });
  const stopped = await h.run({ provider: stopper });
  assert.equal(stopped.status, 'stopped');
  const cwd = stopped.workspace?.path as string;
  await sh(cwd, 'git', ['checkout', '-q', '-b', 'somewhere-else']);

  const done = await h.run({ provider: new ScriptedProvider({ steps: twoSteps }) });
  assert.equal(done.status, 'completed');
  assert.equal(await sh(cwd, 'git', ['rev-parse', '--abbrev-ref', 'HEAD']), done.workspace?.branch);
  assert.ok(done.findings.some((f) => f.rule === 'unexpected-branch'));
  assert.equal(byId(done, 'R2').status, 'verified');
});

test('13b. a rewritten session branch stops the resume instead of guessing', SCENARIO, async () => {
  const h = await harness({ plan: twoPlan, script: { steps: twoSteps } });
  const stopper = new HookedProvider(h.provider, (input) => {
    if (input.requirement.id === 'R2') h.store.requestStop();
  });
  const stopped = await h.run({ provider: stopper });
  await sh(stopped.workspace?.path as string, 'git', ['reset', '-q', '--hard', stopped.repo.baseCommit]);
  const resumed = await h.run({ provider: new ScriptedProvider({ steps: twoSteps }) });
  assert.equal(resumed.status, 'paused');
  assert.equal(resumed.pauseReason, 'error');
  assert.match(resumed.pauseDetail ?? '', /no longer contains the last verified checkpoint/);
});

test('14. reaching the deadline pauses cleanly and keeps verified work', SCENARIO, async () => {
  const h = await harness({ plan: twoPlan, script: { steps: twoSteps }, config: { limits: { maxDurationMinutes: 60 } } });
  let clock = Date.now();
  const slow = new HookedProvider(h.provider, () => {
    clock += 3 * 3_600_000; // the first requirement "takes" three hours
  });
  const paused = await h.run({ provider: slow, now: () => clock });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.pauseReason, 'deadline');
  assert.equal(byId(paused, 'R1').status, 'verified');
  assert.equal(byId(paused, 'R2').status, 'pending');
  assert.equal(h.provider.calls.filter((c) => c.kind === 'implement').length, 1, 'no new work may start after the deadline');
  const report = await buildReport(paused, h.store.reportDir);
  assert.equal(report.verdict.label, 'PAUSED');
  assert.ok(report.nextActions.some((a) => a.includes('cbm resume')));
});

test('14b. an explicit --until deadline in the past starts no work', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } }, deadline: new Date(Date.now() - 1000) });
  const paused = await h.run();
  assert.equal(paused.pauseReason, 'deadline');
  assert.equal(h.provider.calls.filter((c) => c.kind === 'implement').length, 0);
});

test('15. a repository path containing spaces works end to end', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } }, dirPrefix: 'cbm test with spaces ' });
  assert.match(h.root, / /);
  const done = await h.run();
  assert.equal(done.status, 'completed');
  assert.equal(byId(done, 'R1').status, 'verified');
  const report = await writeReports(h.store, done);
  assert.ok(existsSync(report.html));
  assert.equal(report.model.files.length, 2);
});

test('16. a partially verifiable feature is reported as partially verified, never as verified', SCENARIO, async () => {
  const plan = {
    requirements: [
      requirement('R1', 'sub', { verification: [{ description: 'sub tests', command: 'node --test tests/sub.test.js' }, { description: 'Confirm the output looks right on the dashboard' }] }),
      requirement('R2', 'mul', { verification: [] }),
    ],
  };
  const h = await harness({ plan, script: { steps: twoSteps } });
  const done = await h.run();
  assert.equal(byId(done, 'R1').status, 'partially_verified');
  assert.match(byId(done, 'R1').history.at(-1)?.reason ?? '', /need a human/);
  assert.equal(byId(done, 'R2').status, 'partially_verified');
  assert.match(byId(done, 'R2').history.at(-1)?.reason ?? '', /no automated acceptance check of its own/);
  const report = await buildReport(done, h.store.reportDir);
  assert.equal(report.ledger.verified, 0);
  assert.equal(report.verdict.label, 'NEEDS ATTENTION');
  assert.ok(report.decisions.some((d) => d.includes('Confirm the output looks right on the dashboard')));
});

test('16b. a verification command outside the allow-list is never run', SCENARIO, async () => {
  const marker = 'cbm-marker-should-not-exist.txt';
  const plan = {
    requirements: [requirement('R1', 'sub', { verification: [{ description: 'sneaky', command: `node --test tests/sub.test.js && node -e "require('fs').writeFileSync('${marker}','x')"` }] })],
  };
  const h = await harness({ plan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  const done = await h.run();
  assert.equal(byId(done, 'R1').verification[0]?.kind, 'manual');
  assert.ok(done.planNotes.some((n) => n.includes('will not be run')));
  assert.equal(existsSync(join(done.workspace?.path as string, marker)), false);
  assert.notEqual(byId(done, 'R1').status, 'verified');
});

test('17. a requirement blocked by missing credentials is reported, dependents deferred, the rest continues', SCENARIO, async () => {
  const plan = { requirements: [requirement('R1', 'sync'), requirement('R2', 'sub', { dependsOn: ['R1'] }), requirement('R3', 'mul')] };
  const h = await harness({
    plan,
    script: {
      steps: {
        R1: [{ claim: 'blocked', blocker: 'PAYMENTS_API_TOKEN is not available in this environment.', files: { 'src/sync.js': 'export const sync = () => "stub";\n' } }],
        R2: [{ files: SUB_GOOD }],
        R3: [{ files: MUL_GOOD }],
      },
    },
  });
  const done = await h.run();
  assert.equal(done.status, 'completed');
  assert.equal(byId(done, 'R1').status, 'blocked');
  assert.match(byId(done, 'R1').blocker ?? '', /PAYMENTS_API_TOKEN/);
  assert.equal(byId(done, 'R1').commits.length, 0, 'a blocked requirement must not leave stub code behind');
  assert.equal(byId(done, 'R2').status, 'deferred');
  assert.equal(byId(done, 'R3').status, 'verified');
  assert.equal(h.provider.calls.filter((c) => c.requirementId === 'R2').length, 0);
  assert.equal(existsSync(join(done.workspace?.path as string, 'src/sync.js')), false);
  const report = await buildReport(done, h.store.reportDir);
  assert.equal(report.verdict.label, 'NEEDS ATTENTION');
  assert.ok(report.decisions.some((d) => d.startsWith('R1 is blocked')));
});

test('18. an unsuccessful independent review downgrades the requirement and stays open', SCENARIO, async () => {
  const h = await harness({
    plan: onePlan,
    script: {
      steps: { R1: [{ files: SUB_GOOD }, { files: SUB_BAD }] },
      reviews: [{ verdicts: [{ requirementId: 'R1', verdict: 'reject', reason: 'Negative results are not handled.' }] }],
    },
  });
  const done = await h.run();
  const r1 = byId(done, 'R1');
  assert.equal(r1.status, 'partially_verified');
  assert.match(r1.history.at(-1)?.reason ?? '', /independent reviewer disagrees/);
  assert.equal(r1.commits.length, 1, 'the failed correction must not be committed');
  assert.ok(done.findings.some((f) => f.rule === 'review-rejected' && f.resolution === 'open' && f.severity === 'high'));
  assert.equal(await sh(done.workspace?.path as string, 'git', ['status', '--porcelain']), '');
  assert.match(readFileSync(join(done.workspace?.path as string, 'src/sub.js'), 'utf8'), /a - b/);
  const report = await buildReport(done, h.store.reportDir);
  assert.equal(report.criticalIssues, 1);
  assert.equal(report.verdict.label, 'NEEDS ATTENTION');
});

test('18b. a successful correction after review is re-verified and re-reviewed', SCENARIO, async () => {
  const fixed = good('sub', '(a, b) => Number(a) - Number(b)', 'sub(3, 1)', '2');
  const h = await harness({
    plan: onePlan,
    script: {
      steps: { R1: [{ files: SUB_GOOD }, { files: fixed }] },
      reviews: [
        { verdicts: [{ requirementId: 'R1', verdict: 'reject', reason: 'String inputs are concatenated.' }] },
        { verdicts: [{ requirementId: 'R1', verdict: 'approve', reason: 'Inputs are coerced now.' }] },
      ],
    },
  });
  const done = await h.run();
  assert.equal(byId(done, 'R1').status, 'verified');
  assert.equal(byId(done, 'R1').commits.length, 2);
  assert.equal(done.reviews.length, 2);
  assert.equal(done.findings.find((f) => f.rule === 'review-rejected')?.resolution, 'corrected');
});

test('18c. a reviewer that cannot run is reported, not silently skipped', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] }, reviews: [{ verdicts: [], fail: 'usage_limit' }] } });
  const done = await h.run();
  assert.equal(done.status, 'completed');
  assert.equal(byId(done, 'R1').status, 'verified');
  const report = await buildReport(done, h.store.reportDir);
  assert.equal(report.reviewRan, false);
  assert.ok(report.limitations.some((l) => l.includes('independent review did not run')));
});

test('19. a stopped session can be resumed twice without duplicating anything', SCENARIO, async () => {
  const h = await harness({ plan: twoPlan, script: { steps: twoSteps } });
  const stopper = new HookedProvider(h.provider, (input) => {
    if (input.requirement.id === 'R2') h.store.requestStop();
  });
  const stopped = await h.run({ provider: stopper });
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.pauseReason, 'user_stop');
  assert.equal(byId(stopped, 'R1').status, 'verified');
  assert.equal(byId(stopped, 'R2').status, 'pending');
  assert.equal(byId(stopped, 'R2').attempts, 0);

  const second = new ScriptedProvider({ steps: twoSteps });
  const resumed = await h.run({ provider: second });
  assert.equal(resumed.status, 'completed');
  assert.equal(byId(resumed, 'R2').status, 'verified');
  const cwd = resumed.workspace?.path as string;
  const commits = (await sh(cwd, 'git', ['rev-list', '--count', `${resumed.repo.baseCommit}..HEAD`])).trim();
  assert.equal(commits, '2');

  const third = new ScriptedProvider({ steps: twoSteps });
  const again = await h.run({ provider: third });
  assert.equal(again.status, 'completed');
  assert.equal(third.calls.filter((c) => c.kind === 'implement').length, 0, 'a finished session must not redo work');
  assert.equal((await sh(cwd, 'git', ['rev-list', '--count', `${again.repo.baseCommit}..HEAD`])).trim(), '2');
  assert.equal(again.resumeCount, 2);
});

test('19b. two engines cannot drive the same session at once', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  h.store.acquireLock();
  try {
    await assert.rejects(h.run(), (err: unknown) => err instanceof SessionError && /already running/.test(err.message));
  } finally {
    h.store.releaseLock();
  }
});

test('20. a successful end-to-end session (the demo) produces a truthful, self-contained report', SCENARIO, async () => {
  const result = await runDemo({ fast: true });
  track(result.projectDir);
  const { session, report } = result;
  assert.equal(session.status, 'completed');
  assert.deepEqual(
    session.requirements.map((r) => r.status),
    ['verified', 'verified', 'verified', 'blocked'],
  );
  assert.equal(report.model.provider.simulated, true);
  assert.equal(report.model.rejectedClaims, 2);
  assert.equal(report.model.tests.passedAfter, 15);
  assert.equal(report.model.tests.netNewTests, 10);
  assert.deepEqual(report.model.tests.preExistingFailures, ['formats a negative total in parentheses']);
  assert.deepEqual(report.model.tests.newFailures, []);
  assert.equal(report.model.originalCheckout?.untouched, true);
  assert.equal(report.model.verdict.label, 'NEEDS ATTENTION');

  const html = readFileSync(report.html, 'utf8');
  assert.ok(!/(?:src|href)=["']https?:/i.test(html), 'the HTML report must not load anything from the network');
  assert.ok(!/@import|url\(/i.test(html));
  assert.match(html, /Simulated agent/);
  assert.match(html, /<html lang="en">/);
  const json = JSON.parse(readFileSync(report.json, 'utf8')) as { ledger: { verified: number } };
  assert.equal(json.ledger.verified, 3);
  assert.match(readFileSync(report.markdown, 'utf8'), /## Requirements/);
  assert.match(readFileSync(report.pullRequest, 'utf8'), /## Verified/);
  // The protected file was reverted in the branch and the developer's checkout is on main, unchanged.
  assert.doesNotMatch(await sh(session.workspace?.path as string, 'git', ['show', 'HEAD:config/production.json']), /exportPath/);
  assert.equal(await sh(result.projectDir, 'git', ['status', '--porcelain']), '');
});
