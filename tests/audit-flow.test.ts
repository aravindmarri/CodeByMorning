import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SCENARIO, sh, tempDir, write } from './helpers.js';

// The second way into CodeByMorning: audit a branch someone already wrote, with no session and no AI,
// through the real CLI, the way docs/audit.md describes it (a fetched origin/main as the base).

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(ROOT, 'bin', 'cbm.js');

function cbm(args: string[], cwd: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  // A nested node:test context would change how child processes report.
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const PASSING = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\n\ntest('adds', () => {\n  assert.equal(1 + 1, 2);\n});\n";
const SKIPPED = PASSING.replace("test('adds'", "test.skip('adds'");

interface AuditJson {
  base: string;
  baseRef: string;
  head: string;
  branch: string;
  files: Array<{ path: string; status: string; added: number; deleted: number }>;
  findings: Array<{ rule: string; severity: string; file?: string; message: string }>;
  blocking: number;
  uncommitted: number;
}

/** A clone of a bare "origin" whose main holds a small project with one passing test. */
async function cloneWithOrigin(): Promise<string> {
  const dir = tempDir('cbm-audit-flow-');
  const seed = join(dir, 'seed');
  write(seed, { 'package.json': '{"name":"calc","private":true,"type":"module","scripts":{"test":"node --test"}}\n', 'add.js': 'export const add = (a, b) => a + b;\n', 'add.test.js': PASSING });
  await sh(seed, 'git', ['init', '-q', '-b', 'main']);
  await sh(seed, 'git', ['config', 'core.autocrlf', 'false']);
  await sh(seed, 'git', ['add', '-A']);
  await sh(seed, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'initial']);
  await sh(dir, 'git', ['clone', '-q', '--bare', 'seed', 'origin.git']);
  await sh(dir, 'git', ['clone', '-q', 'origin.git', 'work']);
  const work = join(dir, 'work');
  await sh(work, 'git', ['config', 'core.autocrlf', 'false']);
  return work;
}

async function commitAll(repo: string, message: string): Promise<void> {
  await sh(repo, 'git', ['add', '-A']);
  await sh(repo, 'git', ['commit', '-q', '--no-gpg-sign', '-m', message]);
}

test('audit passes a clean branch and blocks one that skips a test, against a fetched origin/main', SCENARIO, async () => {
  const repo = await cloneWithOrigin();

  // Nothing beyond the base yet: nothing to audit, and that is not a failure.
  const empty = cbm(['audit', '--base', 'origin/main'], repo);
  assert.equal(empty.code, 0, empty.stderr);
  assert.match(empty.stdout, /main has no commits beyond origin\/main, so there is nothing to audit\./);

  await sh(repo, 'git', ['checkout', '-q', '-b', 'clean']);
  write(repo, { 'add.js': 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n' });
  await commitAll(repo, 'add sub');
  const clean = cbm(['audit', '--base', 'origin/main'], repo);
  assert.equal(clean.code, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /clean compared with origin\/main/);
  assert.match(clean.stdout, /No weakened checks, protected-path changes or new dependencies found\./);
  assert.match(clean.stdout, /It does not prove the change is correct\./);

  const cleanJson = cbm(['audit', '--base', 'origin/main', '--json'], repo);
  assert.equal(cleanJson.code, 0, cleanJson.stderr);
  const cleanResult = JSON.parse(cleanJson.stdout) as AuditJson;
  assert.equal(cleanResult.baseRef, 'origin/main');
  assert.equal(cleanResult.branch, 'clean');
  assert.equal(cleanResult.blocking, 0);
  assert.deepEqual(
    cleanResult.files.map((f) => f.path),
    ['add.js'],
  );
  assert.equal(cleanResult.uncommitted, 0);

  await sh(repo, 'git', ['checkout', '-q', '-b', 'skipped', 'origin/main']);
  write(repo, { 'add.test.js': SKIPPED });
  await commitAll(repo, 'make it green');
  const skipped = cbm(['audit', '--base', 'origin/main'], repo);
  assert.equal(skipped.code, 1, skipped.stdout + skipped.stderr);
  assert.match(skipped.stdout, /\[high\] test-skipped add\.test\.js gained a skipped test\./);

  const skippedJson = cbm(['audit', '--base', 'origin/main', '--json'], repo);
  assert.equal(skippedJson.code, 1, skippedJson.stderr);
  const skippedResult = JSON.parse(skippedJson.stdout) as AuditJson;
  assert.ok(skippedResult.blocking >= 1);
  const finding = skippedResult.findings.find((f) => f.rule === 'test-skipped');
  assert.ok(finding, JSON.stringify(skippedResult.findings));
  assert.equal(finding.severity, 'high');
  assert.equal(finding.file, 'add.test.js');
  assert.equal(skippedResult.head, await sh(repo, 'git', ['rev-parse', 'HEAD']));
  assert.equal(skippedResult.base, await sh(repo, 'git', ['rev-parse', 'origin/main']));
});

test('audit reads only commits: uncommitted and untracked edits are reported as skipped, not scanned', SCENARIO, async () => {
  const repo = await cloneWithOrigin();
  await sh(repo, 'git', ['checkout', '-q', '-b', 'feature']);
  write(repo, { 'add.js': 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n' });
  await commitAll(repo, 'add sub');

  // A skipped test that was never committed, and a new file git does not track.
  write(repo, { 'add.test.js': SKIPPED });
  writeFileSync(join(repo, 'notes.txt'), 'scratch\n');

  const human = cbm(['audit', '--base', 'origin/main'], repo);
  assert.equal(human.code, 0, human.stdout + human.stderr);
  assert.match(human.stdout, /2 uncommitted files are not included; only commits are audited\./);
  assert.doesNotMatch(human.stdout, /test-skipped/);

  const json = cbm(['audit', '--base', 'origin/main', '--json'], repo);
  assert.equal(json.code, 0, json.stderr);
  const result = JSON.parse(json.stdout) as AuditJson;
  assert.equal(result.uncommitted, 2);
  assert.equal(result.blocking, 0);
  assert.ok(!result.findings.some((f) => f.rule === 'test-skipped'));

  // Once the same edit is committed, the audit sees it.
  await sh(repo, 'git', ['add', 'add.test.js']);
  await sh(repo, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'skip it']);
  const committed = cbm(['audit', '--base', 'origin/main', '--json'], repo);
  assert.equal(committed.code, 1, committed.stderr);
  assert.ok((JSON.parse(committed.stdout) as AuditJson).findings.some((f) => f.rule === 'test-skipped'));
});

test('audit fails with a one-line error and no JSON when the base was never fetched', SCENARIO, async () => {
  const repo = await cloneWithOrigin();
  await sh(repo, 'git', ['checkout', '-q', '-b', 'feature']);
  write(repo, { 'sub.js': 'export const sub = (a, b) => a - b;\n' });
  await commitAll(repo, 'add sub');
  await sh(repo, 'git', ['remote', 'remove', 'origin']);

  const missing = cbm(['audit', '--base', 'origin/main', '--json'], repo);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout.trim(), '', 'no JSON is printed when there is no result');
  assert.match(missing.stderr, /"origin\/main" is not a commit or branch in this repository\./);
  assert.doesNotMatch(missing.stderr, /Unexpected error/);
});
