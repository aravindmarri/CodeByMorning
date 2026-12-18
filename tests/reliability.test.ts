import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { auditBranch } from '../src/core/audit.js';
import { runCheck } from '../src/core/checks.js';
import * as git from '../src/core/git.js';
import { UserError } from '../src/util/errors.js';
import { BoundedText, isProcessAlive, run, sleep } from '../src/util/proc.js';
import { BASE_FILES, SCENARIO, SUB_GOOD, byId, harness, makeRepo, requirement, sh, tempDir, write } from './helpers.js';

/** Run `body` with a smaller scan limit, so a diff over the limit does not have to be tens of megabytes. */
async function withDiffLimit<T>(chars: number, body: () => Promise<T>): Promise<T> {
  const saved = git.scanLimits.diffChars;
  git.scanLimits.diffChars = chars;
  try {
    return await body();
  } finally {
    git.scanLimits.diffChars = saved;
  }
}

/** Long lines keep the line count low (and under the session's changed-lines limit) while the diff is large. */
const bulk = (label: string, chars: number) => `${Array.from({ length: Math.ceil(chars / 100_000) }, (_, i) => `${label} ${i} ${'x'.repeat(100_000)}`).join('\n')}\n`;
const wellFormed = (text: string) => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);
const SKIPPED = (BASE_FILES['tests/add.test.js'] as string).replace("test('add works'", "test.skip('add works'");

test('audit finds a skipped test in the middle of a branch diff larger than the old output cap', SCENARIO, async () => {
  const root = await makeRepo();
  await sh(root, 'git', ['checkout', '-q', '-b', 'feature']);
  write(root, { 'a-bulk.txt': bulk('a', 1_500_000), 'tests/add.test.js': SKIPPED, 'z-bulk.txt': bulk('z', 1_500_000) });
  await sh(root, 'git', ['add', '-A']);
  await sh(root, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'big change']);
  const result = await auditBranch(root, 'main');
  assert.ok(
    result.findings.some((f) => f.rule === 'test-skipped' && f.file === 'tests/add.test.js'),
    `expected a test-skipped finding, got: ${result.findings.map((f) => f.rule).join(', ')}`,
  );
  assert.ok(result.blocking > 0);
});

test('the engine rejects a skipped test hidden in the middle of a large attempt diff', SCENARIO, async () => {
  const h = await harness({
    plan: { requirements: [requirement('R1', 'sub')] },
    script: { steps: { R1: [{ files: { ...SUB_GOOD, 'a-bulk.txt': bulk('a', 1_500_000), 'tests/add.test.js': SKIPPED, 'z-bulk.txt': bulk('z', 1_500_000) } }] } },
    config: { limits: { maxAttemptsPerRequirement: 1 } },
  });
  const done = await h.run();
  assert.equal(done.attempts[0]?.outcome, 'integrity_rejected');
  assert.notEqual(byId(done, 'R1').status, 'verified');
});

test('multibyte output is never split inside a character', async () => {
  const dir = tempDir('cbm-rel-');
  write(dir, { 'emit.js': "process.stdout.write('x' + '日本😀'.repeat(200000));\n" });
  const result = await run(process.execPath, [join(dir, 'emit.js')], { maxOutputBytes: 1001 });
  assert.equal(result.exitCode, 0);
  assert.ok(wellFormed(result.stdout), 'stdout holds a broken surrogate pair');
  assert.ok(wellFormed(result.output), 'output holds a broken surrogate pair');
  assert.ok(!result.stdout.includes('\ufffd'), 'stdout holds a replacement character');
});

test('a test summary followed by a lot of output is still read', async () => {
  const dir = tempDir('cbm-rel-');
  write(dir, {
    'noisy.js': [
      "const noise = (n) => { for (let i = 0; i < n; i++) process.stdout.write('src/module' + i + '.js | 100 | 100 | 100 | ' + '-'.repeat(60) + '\\n'); };",
      'noise(15000);',
      "process.stdout.write('not ok 7 - breaks on empty input\\n');",
      'noise(15000);',
      "process.stdout.write('# tests 12\\n# pass 11\\n# fail 1\\n');",
      'noise(15000);',
    ].join('\n'),
  });
  const run1 = await runCheck(
    { id: 'test', name: 'Tests', kind: 'test', command: 'node noisy.js' },
    { cwd: dir, phase: 'baseline', evidenceDir: join(dir, 'evidence'), label: 'base', defaultTimeoutSec: 60 },
  );
  assert.equal(run1.tests?.passed, 11);
  assert.equal(run1.tests?.failed, 1);
  assert.deepEqual(run1.tests?.failedNames, ['breaks on empty input']);
  assert.equal(run1.outputIncomplete, undefined, 'every result line was kept, so the counts are complete');
});

test('audit reports a diff it could not read completely as a blocking diff-incomplete finding, never as clean', SCENARIO, async () => {
  const root = await makeRepo();
  await sh(root, 'git', ['checkout', '-q', '-b', 'feature']);
  write(root, { 'a-bulk.txt': bulk('a', 200_000), 'tests/add.test.js': SKIPPED, 'z-bulk.txt': bulk('z', 200_000) });
  await sh(root, 'git', ['add', '-A']);
  await sh(root, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'big change']);
  const result = await withDiffLimit(150_000, () => auditBranch(root, 'main'));
  assert.equal(result.complete, false);
  const incomplete = result.findings.find((f) => f.rule === 'diff-incomplete');
  assert.ok(incomplete, `expected a diff-incomplete finding, got: ${result.findings.map((f) => f.rule).join(', ')}`);
  assert.equal(incomplete.severity, 'high');
  assert.match(incomplete.message, /longer than the 150,000 characters that can be scanned/);
  assert.ok(result.blocking > 0, 'an incomplete audit must block (exit code 1)');

  // Within the limit the same branch is read whole and the skipped test is named.
  const whole = await auditBranch(root, 'main');
  assert.equal(whole.complete, true);
  assert.ok(!whole.findings.some((f) => f.rule === 'diff-incomplete'));
  assert.ok(whole.findings.some((f) => f.rule === 'test-skipped'));
});

test('an incomplete scan still reports what it read whole, and nothing from a partly read file', SCENARIO, async () => {
  const root = await makeRepo();
  await sh(root, 'git', ['checkout', '-q', '-b', 'feature']);
  write(root, { 'tests/add.test.js': SKIPPED, 'z-bulk.txt': bulk('z', 400_000) });
  await sh(root, 'git', ['add', '-A']);
  await sh(root, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'skip then bulk']);
  const scanned = await withDiffLimit(150_000, () => git.diffForScan(root, 'main', 'HEAD'));
  assert.equal(scanned.complete, false);
  assert.match(scanned.text, /^\+test\.skip\('add works'/m);
  assert.ok(!scanned.text.includes('z-bulk.txt'), 'a file section that was cut must be left out whole');
  assert.ok(!scanned.text.includes('characters omitted'));
  await assert.rejects(
    withDiffLimit(150_000, () => git.diffText(root, 'main', 'HEAD')),
    (err: unknown) => err instanceof git.OutputTooLargeError,
  );
  const result = await withDiffLimit(150_000, () => auditBranch(root, 'main'));
  assert.ok(result.findings.some((f) => f.rule === 'test-skipped'));
  assert.ok(result.findings.some((f) => f.rule === 'diff-incomplete'));
});

test('the engine does not mark a requirement verified when its diff could not be scanned completely', SCENARIO, async () => {
  const h = await harness({
    plan: { requirements: [requirement('R1', 'sub')] },
    script: { steps: { R1: [{ files: { ...SUB_GOOD, 'z-bulk.txt': bulk('z', 300_000) } }] } },
    config: { limits: { maxAttemptsPerRequirement: 1 } },
  });
  const done = await withDiffLimit(150_000, () => h.run());
  const r1 = byId(done, 'R1');
  assert.equal(done.attempts[0]?.outcome, 'partially_verified');
  assert.equal(r1.status, 'partially_verified');
  assert.match(r1.history.at(-1)?.reason ?? '', /too large for the integrity scan to read completely \(over 150,000 characters\)/);
  assert.ok(done.findings.some((f) => f.rule === 'diff-incomplete' && f.resolution === 'open' && f.severity === 'high'));
});

test('test results are read from a summary that only the collected result lines still hold', async () => {
  const dir = tempDir('cbm-rel-');
  write(dir, { 'many.js': "let out = ''; for (let i = 0; i < 120000; i++) out += 'ok ' + i + ' - case ' + i + '\\n'; process.stdout.write(out + '# pass 120000\\n# fail 0\\n');\n" });
  const check = await runCheck(
    { id: 'test', name: 'Tests', kind: 'test', command: 'node many.js' },
    { cwd: dir, phase: 'baseline', evidenceDir: join(dir, 'evidence'), label: 'base', defaultTimeoutSec: 60 },
  );
  assert.equal(check.tests?.passed, 120000);
  assert.equal(check.outputIncomplete, true, 'more result lines than fit must be flagged');
});

test('captured output stays within its cap while the process runs', async () => {
  const kept = new BoundedText(1000);
  for (let i = 0; i < 10_000; i++) kept.push(`${String(i).padStart(9, '0')}\n`);
  assert.equal(kept.truncated, true);
  const text = kept.text();
  assert.ok(text.length < 1100, `kept ${text.length} characters`);
  assert.ok(text.startsWith('000000000\n'));
  assert.ok(text.endsWith('000009999\n'));
  assert.match(text, /\.\.\. \[99000 characters omitted\] \.\.\./);

  const dir = tempDir('cbm-rel-');
  write(dir, { 'flood.js': "const line = 'y'.repeat(1023) + '\\n'; for (let i = 0; i < 20000; i++) process.stdout.write(line); process.stderr.write('done\\n');\n" });
  const result = await run(process.execPath, [join(dir, 'flood.js')], { maxOutputBytes: 100_000, keepLines: (l) => l === 'done' });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdoutTruncated, true);
  assert.equal(result.stderrTruncated, false);
  assert.ok(result.stdout.length < 101_000);
  assert.ok(result.output.length < 101_000);
  assert.equal(result.lines, 'done\n');
  assert.equal(result.linesTruncated, false);
});

test('a timed-out command is stopped with everything it started, and its streams are released', SCENARIO, async () => {
  const dir = tempDir('cbm-rel-');
  write(dir, {
    'grandchild.js': "process.on('SIGTERM', () => {}); setInterval(() => process.stdout.write('.'), 50);\n",
    'parent.js': [
      "const { spawn } = require('node:child_process');",
      "const path = require('node:path');",
      "const child = spawn(process.execPath, [path.join(__dirname, 'grandchild.js')], { stdio: ['ignore', 'inherit', 'inherit'] });",
      "process.stdout.write('grandchild ' + child.pid + '\\n');",
      "process.on('SIGTERM', () => {});",
      'setInterval(() => {}, 1000);',
    ].join('\n'),
  });
  let child: ChildProcess | undefined;
  const result = await run(process.execPath, [join(dir, 'parent.js')], { timeoutMs: 1500, onSpawn: (c) => (child = c) });
  assert.equal(result.timedOut, true);
  assert.ok(result.durationMs < 15_000, `took ${result.durationMs}ms`);
  const pid = Number(/grandchild (\d+)/.exec(result.stdout)?.[1]);
  assert.ok(pid > 0, `no grandchild pid in: ${result.stdout.slice(0, 200)}`);
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) {
    alive = isProcessAlive(pid);
    if (alive) await sleep(250);
  }
  assert.equal(alive, false, 'the grandchild outlived the timeout');
  assert.equal(child?.stdout?.listenerCount('data'), 0);
  assert.equal(child?.stderr?.listenerCount('data'), 0);
});

test('audit in a shallow clone explains how to fetch the history instead of crashing', SCENARIO, async () => {
  const origin = await makeRepo();
  await sh(origin, 'git', ['checkout', '-q', '-b', 'feature']);
  write(origin, { 'src/sub.js': 'export const sub = (a, b) => a - b;\n' });
  await sh(origin, 'git', ['add', '-A']);
  await sh(origin, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'feature work']);
  await sh(origin, 'git', ['checkout', '-q', 'main']);
  write(origin, { 'README.md': '# calc\n\nMore.\n' });
  await sh(origin, 'git', ['commit', '-q', '--no-gpg-sign', '-am', 'main moves on']);
  const clone = join(tempDir('cbm-shallow-'), 'clone');
  await sh(origin, 'git', ['clone', '-q', '--depth', '1', '--branch', 'feature', pathToFileURL(origin).href, clone]);
  await sh(clone, 'git', ['fetch', '-q', '--depth', '1', 'origin', 'main:refs/remotes/origin/main']);
  await assert.rejects(auditBranch(clone, 'origin/main'), (err: unknown) => {
    assert.ok(err instanceof UserError, `expected a one-line UserError, got ${String(err)}`);
    assert.match(err.message, /too shallow/);
    assert.match(err.message, /git fetch --unshallow/);
    assert.match(err.message, /fetch-depth: 0/);
    return true;
  });
});

test('audit reports a branch over the session size limits as a non-blocking finding', SCENARIO, async () => {
  const root = await makeRepo();
  await sh(root, 'git', ['checkout', '-q', '-b', 'feature']);
  write(root, Object.fromEntries(Array.from({ length: 61 }, (_, i) => [`docs/page-${i}.md`, `# Page ${i}\n`])));
  await sh(root, 'git', ['add', '-A']);
  await sh(root, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'many pages']);
  const result = await auditBranch(root, 'main');
  const size = result.findings.find((f) => f.rule === 'too-many-files');
  assert.ok(size, `expected too-many-files, got: ${result.findings.map((f) => f.rule).join(', ')}`);
  assert.equal(size.severity, 'low');
  assert.equal(size.message, '61 files changed; review a change this large in parts.');
  assert.equal(result.blocking, 0);
});
