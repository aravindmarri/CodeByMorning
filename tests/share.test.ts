import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Requirement } from '../src/core/types.js';
import type { ReportModel } from '../src/report/model.js';
import { SHARE_FIELDS, SHARE_SCHEMA, buildShareReport } from '../src/report/share.js';
import { good, makeRepo, requirement, tempDir } from './helpers.js';

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'bin', 'cbm.js');

// Every sensitive value is made up here. The token shapes are assembled at run time so the
// source file itself never holds a credential-shaped string.
const TOKEN_GH = ['ghp', '_', 'Zq9'.repeat(12)].join('');
const TOKEN_ANTHROPIC = ['sk', '-ant-', 'api03-', 'Xy7'.repeat(16)].join('');
const EMAIL = 'jane.private@corp-internal.example';
const WIN_PATH = 'C:\\Users\\janeprivate\\source\\acme-secret\\src\\billing.ts';
const POSIX_HOME = '/home/janeprivate/work/acme-secret';
const HOST = 'build-07.corp-internal.example';
const PRIVATE_CODE = 'const ACME_SECRET_MARGIN = 0.4217;';

const SENSITIVE = [TOKEN_GH, TOKEN_ANTHROPIC, EMAIL, 'janeprivate', 'acme-secret', 'corp-internal', HOST, 'ACME_SECRET_MARGIN', '0.4217', 'billing', 'Quarterly margin', 'hidden-req-id'];

function req(id: string, extra: Partial<Requirement> = {}): Requirement {
  return {
    id,
    title: `Quarterly margin report for ${EMAIL}`,
    original: `please fix ${WIN_PATH} using ${TOKEN_GH}`,
    acceptance: [`works on ${HOST}`, PRIVATE_CODE],
    priority: 'must',
    dependsOn: [],
    status: 'verified',
    files: [WIN_PATH, `${POSIX_HOME}/lib/billing.py`],
    verification: [
      { id: `${id}.V1`, kind: 'command', description: `ssh ${HOST}`, command: `npm test -- --token ${TOKEN_ANTHROPIC}` },
      { id: `${id}.V2`, kind: 'manual', description: `ask ${EMAIL}` },
    ],
    evidence: [
      { at: '2026-01-01T06:00:00.000Z', kind: 'command', passed: true, summary: PRIVATE_CODE, command: `curl https://${HOST}/`, logFile: `${POSIX_HOME}/log.txt` },
      { at: '2026-01-01T06:01:00.000Z', kind: 'review', passed: false, summary: `diff of ${WIN_PATH}` },
    ],
    risk: `leaks ${TOKEN_GH}`,
    attempts: 2,
    claim: 'complete',
    claimSummary: `done on ${HOST}`,
    blocker: `needs ${TOKEN_ANTHROPIC}`,
    commits: ['0123456789abcdef0123456789abcdef01234567'],
    changedFiles: [WIN_PATH],
    history: [{ at: '2026-01-01T06:00:00.000Z', status: 'verified', reason: `checked by ${EMAIL}` }],
    ...extra,
  };
}

function sensitiveModel(): ReportModel {
  const finding = (resolution: 'open' | 'reverted') => ({
    id: 'F1',
    at: '2026-01-01T06:00:00.000Z',
    source: 'integrity' as const,
    rule: 'test-skipped',
    severity: 'high' as const,
    message: `skipped a test in ${WIN_PATH}`,
    file: `${POSIX_HOME}/test.py`,
    requirementId: 'hidden-req-id',
    resolution,
    detail: PRIVATE_CODE,
  });
  return {
    generatedAt: '2026-01-01T07:00:00.000Z',
    toolVersion: '0.1.0',
    sessionId: `20260101-060000-${HOST}`,
    repoName: 'acme-secret',
    request: `Fix billing in ${WIN_PATH}. Token ${TOKEN_GH}. Mail ${EMAIL}. Host ${HOST}. ${PRIVATE_CODE}`,
    greetingName: 'janeprivate',
    mode: 'overnight',
    status: 'paused',
    pauseReason: 'usage_limit',
    pauseDetail: `limit reached on ${HOST} for ${EMAIL}`,
    verdict: { label: 'PAUSED', tone: 'warn', sentence: `paused at ${POSIX_HOME}` },
    provider: { name: 'claude-code', simulated: false, model: `model-for-${EMAIL}` },
    startedAt: '2026-01-01T06:00:00.000Z',
    finishedAt: '2026-01-01T06:30:00.000Z',
    deadline: '2026-01-01T07:00:00.000Z',
    productiveMs: 1_500_000,
    resumeCount: 1,
    ledger: { total: 2, verified: 1, partiallyVerified: 0, implemented: 0, blocked: 1, failed: 0, deferred: 0, pending: 0 },
    requirements: [req('hidden-req-id'), req('R-other', { status: 'blocked', dependsOn: ['hidden-req-id', 'unknown-id'], claim: 'blocked' })],
    checks: [
      {
        name: `acme-secret tests on ${HOST}`,
        command: `pytest ${POSIX_HOME} --key ${TOKEN_ANTHROPIC}`,
        before: '9 passed, 1 failed',
        after: '10 passed, 0 failed',
        beforePassed: false,
        afterPassed: true,
        tone: 'ok',
      },
      { name: 'lint', command: 'npm run lint', before: `failed in ${WIN_PATH}`, after: 'failed (exit 2)', beforePassed: false, afterPassed: false, tone: 'warn' },
    ],
    tests: { measured: true, passedBefore: 9, failedBefore: 1, passedAfter: 10, failedAfter: 0, skippedAfter: 0, netNewTests: 1, preExistingFailures: [`test_margin in ${WIN_PATH}`], newFailures: [] },
    files: [
      { path: 'src/acme-secret/billing.ts', status: 'M', added: 12, deleted: 3 },
      { path: `${POSIX_HOME}/janeprivate.weird-extension-name`, status: 'A', added: 1, deleted: 0 },
      { path: 'assets/logo-billing.PNG', status: 'A', added: 0, deleted: 0, binary: true },
    ],
    linesAdded: 13,
    linesDeleted: 3,
    commits: [{ commit: '0123456789abcdef0123456789abcdef01234567', subject: `Quarterly margin for ${EMAIL}` }],
    branch: 'cbm/acme-secret',
    baseBranch: 'janeprivate/main',
    baseCommit: 'fedcba9876543210fedcba9876543210fedcba98',
    headCommit: '0123456789abcdef0123456789abcdef01234567',
    worktreePath: POSIX_HOME,
    openFindings: [finding('open')],
    handledFindings: [{ ...finding('reverted'), rule: `custom rule with ${EMAIL}`, source: 'review' }],
    criticalIssues: 1,
    rejectedClaims: 1,
    rejectedAttempts: [
      {
        requirementId: 'hidden-req-id',
        requirementTitle: `Bill ${EMAIL}`,
        attempt: 1,
        claim: PRIVATE_CODE,
        outcome: 'verification_failed',
        caughtBy: [{ kind: 'evidence', summary: `failed on ${HOST}`, command: `pytest ${POSIX_HOME}`, logFile: 'evidence/hidden.log' }],
        finalStatus: 'verified',
      },
    ],
    attemptsTotal: 4,
    reviews: [
      {
        at: '2026-01-01T06:20:00.000Z',
        simulated: false,
        round: 1,
        verdicts: [
          { requirementId: 'hidden-req-id', verdict: 'approve', reason: PRIVATE_CODE },
          { requirementId: 'R-other', verdict: 'reject', reason: `see ${HOST}` },
        ],
        notes: [`note from ${EMAIL}`],
      },
    ],
    reviewRan: true,
    decisions: [`ask ${EMAIL}`],
    nextActions: [`cd ${WIN_PATH}`],
    reproduce: [`cd "${POSIX_HOME}"`, `npm test -- --token ${TOKEN_ANTHROPIC}`],
    limitations: [`runs on ${HOST}`],
    notes: [PRIVATE_CODE],
    originalCheckout: { untouched: true, detail: `checked ${WIN_PATH}` },
    usage: { providerCalls: 5, reportedCostUsd: 1.25, usageLimitHits: 1 },
    diffs: [{ requirementId: 'hidden-req-id', diff: `+${PRIVATE_CODE}`, truncated: false }],
    reportDir: `${POSIX_HOME}/.codebymorning/sessions/x/report`,
  };
}

/** Every key path in a JSON value, written the way SHARE_FIELDS writes them. */
function keyPaths(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => [`${prefix}[]`, ...keyPaths(item, `${prefix}[]`)]);
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      return [path, ...keyPaths(child, path)];
    });
  }
  return [];
}

function assertClean(text: string): void {
  for (const value of SENSITIVE) assert.ok(!text.toLowerCase().includes(value.toLowerCase()), `share output contains "${value}":\n${text}`);
  assert.doesNotMatch(text, /@/, 'no email-like text');
  assert.doesNotMatch(text, /[A-Za-z]:\\|\\\\|\/home\/|\/Users\//, 'no absolute paths');
}

function assertAllowListed(share: unknown): void {
  const allowed = new Set(SHARE_FIELDS);
  const extra = [...new Set(keyPaths(share))].filter((path) => !allowed.has(path));
  assert.deepEqual(extra, [], 'every key in the share file is on the allow-list');
}

test('the share report drops every free-text, path and identity value', () => {
  const share = buildShareReport(sensitiveModel(), { platform: 'win32', nodeVersion: '22.11.0' });
  assertClean(JSON.stringify(share, null, 2));
  assertAllowListed(share);
});

test('the share report keeps what a maintainer needs to reproduce a problem', () => {
  const share = buildShareReport(sensitiveModel(), { platform: 'win32', nodeVersion: '22.11.0' });
  assert.equal(share.schema, SHARE_SCHEMA);
  assert.deepEqual(share.tool, { version: '0.1.0' });
  assert.deepEqual(share.runtime, { os: 'windows', node: '22.11.0' });
  assert.deepEqual(share.provider, { kind: 'claude-code', simulated: false });
  assert.equal(share.session.status, 'paused');
  assert.equal(share.session.pauseReason, 'usage_limit');
  assert.equal(share.session.verdict, 'PAUSED');
  assert.equal(share.session.productiveMs, 1_500_000);
  assert.equal(share.session.elapsedMs, 30 * 60_000);
  assert.equal(share.session.checkoutUntouched, true);
  assert.deepEqual(
    share.requirements.map((r) => [r.id, r.status, r.dependsOn]),
    [
      ['R1', 'verified', []],
      ['R2', 'blocked', ['R1']],
    ],
  );
  assert.deepEqual(share.requirements[0]?.verification, { commands: 1, manual: 1 });
  assert.deepEqual(share.requirements[0]?.evidence, { passed: 1, failed: 1 });
  assert.deepEqual(
    share.checks.map((c) => [c.id, c.before, c.after]),
    [
      ['check-1', '9 passed, 1 failed', '10 passed, 0 failed'],
      ['check-2', 'other', 'failed (exit 2)'],
    ],
  );
  assert.equal(share.tests.preExistingFailures, 1);
  assert.deepEqual(
    share.changes.files.map((f) => f.path),
    ['file-1.ts', 'file-2', 'file-3.png'],
  );
  assert.equal(share.changes.commits, 1);
  assert.deepEqual(
    share.findings.map((f) => [f.rule, f.severity, f.source, f.resolution, f.requirement]),
    [
      ['test-skipped', 'high', 'integrity', 'open', 'R1'],
      ['other', 'high', 'review', 'reverted', 'R1'],
    ],
  );
  assert.deepEqual(share.reviews, [{ round: 1, simulated: false, approve: 1, reject: 1, uncertain: 0 }]);
  assert.deepEqual(share.usage, { providerCalls: 5, usageLimitHits: 1, reportedCostUsd: 1.25 });
});

test('values outside the known lists become "other" instead of being copied', () => {
  const model = sensitiveModel();
  model.provider = { name: `custom-${HOST}`, simulated: true };
  model.verdict = { label: `DONE BY ${EMAIL}`, tone: 'ok', sentence: '' };
  model.toolVersion = `0.1.0 (${HOST})`;
  const share = buildShareReport(model, { platform: 'sunos', nodeVersion: `22.0.0-${HOST}` });
  assert.deepEqual(share.provider, { kind: 'other', simulated: true });
  assert.equal(share.session.verdict, 'other');
  assert.equal(share.tool.version, 'unknown');
  assert.deepEqual(share.runtime, { os: 'other', node: 'unknown' });
  assertClean(JSON.stringify(share));
  assertAllowListed(share);
});

test('cbm report --share writes a clean report.share.json for a real session', async () => {
  const repo = await makeRepo({}, 'cbm-share-acme-secret-');
  const feature = 'acmesecretmargin';
  const plan = { requirements: [requirement('R1', feature, { title: `Quarterly margin for ${EMAIL}` })] };
  const script = { plan, steps: { R1: [{ claim: 'complete', summary: `Done on ${HOST}.`, files: good(feature, '() => 42', `${feature}()`, '42') }] } };
  const scriptFile = join(tempDir('cbm-share-script-'), 'script.json');
  writeFileSync(scriptFile, JSON.stringify(script), 'utf8');
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.CBM_SCRIPT;
  const cbm = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: 'utf8', env });

  const started = cbm(['start', `Add ${feature} for ${EMAIL}, token ${TOKEN_GH}`, '--script', scriptFile, '--no-review']);
  assert.equal(started.status, 0, `${started.stdout}\n${started.stderr}`);

  const mixed = cbm(['report', '--share', '--format', 'json']);
  assert.equal(mixed.status, 1, mixed.stdout);
  assert.match(mixed.stderr, /--share/);

  const shared = cbm(['report', '--share']);
  assert.equal(shared.status, 0, shared.stderr);
  const file = shared.stdout.trim().split('\n')[0]?.split(': ').pop()?.trim() ?? '';
  assert.ok(file.endsWith('report.share.json') && existsSync(file), shared.stdout);
  const text = readFileSync(file, 'utf8');
  assertClean(text);
  assert.ok(!text.includes(feature), text);
  assert.ok(!text.includes('node --test'), text);
  const share = JSON.parse(text);
  assertAllowListed(share);
  assert.equal(share.provider.kind, 'scripted');
  assert.equal(share.provider.simulated, true);
  assert.equal(share.ledger.verified, 1);
  assert.deepEqual(
    share.changes.files.map((f: { path: string }) => f.path),
    ['file-1.js', 'file-2.js'],
  );
});
