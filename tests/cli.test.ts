import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(ROOT, 'bin', 'cbm.js');

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  // A nested node:test context would change how child test runs report.
  delete env.NODE_TEST_CONTEXT;
  delete env.CBM_SCRIPT;
  return env;
}

function cbm(args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: childEnv() });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, all: `${result.stdout}\n${result.stderr}` };
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: childEnv() });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function tempDir(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, 'utf8');
  }
}

const MATH = 'export function add(a, b) {\n  return a + b;\n}\n';
const MATH_TEST = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { add } from './math.js';\n\ntest('adds', () => {\n  assert.equal(add(2, 3), 5);\n});\n";
const MULTIPLY = `${MATH}\nexport function multiply(a, b) {\n  return a * b;\n}\n`;
const MULTIPLY_TEST =
  "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { multiply } from './math.js';\n\ntest('multiplies', () => {\n  assert.equal(multiply(2, 3), 6);\n});\n";
const NEGATE_TEST =
  "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { negate } from './negate.js';\n\ntest('negates', () => {\n  assert.equal(negate(2), -2);\n});\n";

/** A small committed JavaScript project with one passing test. */
function makeRepo(): string {
  const repo = tempDir('cbm-cli-');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.name', 'Test']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  write(repo, {
    'package.json': `${JSON.stringify({ name: 'calc', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
    'math.js': MATH,
    'math.test.js': MATH_TEST,
  });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'init']);
  return repo;
}

function writeScript(script: unknown): string {
  const file = join(tempDir('cbm-cli-script-'), 'script.json');
  writeFileSync(file, typeof script === 'string' ? script : JSON.stringify(script, null, 2), 'utf8');
  return file;
}

const multiplyRequirement = {
  id: 'R1',
  title: 'Add multiply',
  original: 'add a multiply function',
  acceptance: ['multiply(a, b) returns a * b'],
  priority: 'must',
  files: ['math.js', 'multiply.test.js'],
  verification: [{ description: 'Multiply tests', command: 'node --test multiply.test.js' }],
};
const negateRequirement = {
  id: 'R2',
  title: 'Add negate',
  original: 'add a negate function',
  acceptance: ['negate(a) returns -a'],
  priority: 'should',
  files: ['negate.js', 'negate.test.js'],
  verification: [{ description: 'Negate tests', command: 'node --test negate.test.js' }],
};
const multiplyStep = { claim: 'complete', summary: 'Added multiply with a test.', files: { 'math.js': MULTIPLY, 'multiply.test.js': MULTIPLY_TEST } };

function assertUserError(result: ReturnType<typeof cbm>, message: RegExp | string): void {
  assert.equal(result.code, 1, result.all);
  if (typeof message === 'string') assert.ok(result.stderr.includes(message), result.all);
  else assert.match(result.stderr, message);
  assert.doesNotMatch(result.all, /Unexpected error|\n\s+at .+:\d+:\d+|Please report this/);
  assert.equal(result.stderr.trim().split('\n').length, 1, `expected one line, got:\n${result.stderr}`);
}

function assertNothingCreated(repo: string): void {
  assert.equal(existsSync(join(repo, '.codebymorning', 'sessions')), false, 'no session directory');
  assert.equal(git(repo, ['branch', '--list', 'cbm/*']), '', 'no session branch');
  assert.equal(git(repo, ['worktree', 'list']).split('\n').length, 1, 'no extra worktree');
}

test('mistyped times and durations are one-line errors and create nothing', () => {
  const repo = makeRepo();
  assertUserError(cbm(['start', 'x', '--until', '25:99'], repo), '"25:99" is not a valid time of day.');
  assertUserError(cbm(['start', 'x', '--until', 'someday'], repo), 'Cannot read "someday" as a deadline.');
  assertUserError(cbm(['start', 'x', '--for', 'banana'], repo), 'Cannot read "banana" as a duration.');
  assertUserError(cbm(['start', 'x', '--max-attempts', '0'], repo), '--max-attempts must be a whole number from 1 to 10.');
  assertNothingCreated(repo);
});

test('audit reports a missing repository or base as a one-line error', () => {
  assertUserError(cbm(['audit'], tempDir('cbm-cli-plain-')), 'This directory is not inside a Git repository.');
  const repo = makeRepo();
  assertUserError(cbm(['audit', '--base', 'nosuch'], repo), '"nosuch" is not a commit or branch in this repository.');
});

test('a script is validated before any session, worktree or branch exists', () => {
  const repo = makeRepo();
  assertUserError(cbm(['start', 'x', '--script', join(repo, 'missing.json')], repo), /Could not read the script file .*missing\.json/);
  assertUserError(cbm(['start', 'x', '--script', writeScript('{ not json')], repo), /Could not read the script file /);
  assertUserError(cbm(['start', 'x', '--script', writeScript('[]')], repo), /must contain a JSON object\./);
  assertUserError(cbm(['start', 'x', '--script', writeScript({})], repo), /has neither a "plan" nor "steps"/);
  assertUserError(cbm(['start', 'x', '--script', writeScript({ steps: { R1: [multiplyStep] } })], repo), /has no "plan"\. Add one, or pass --plan <file> or --focus\./);
  assertUserError(cbm(['start', 'x', '--script', writeScript({ plan: { requirements: [] }, steps: [] })], repo), /"steps" must be an object keyed by requirement id\./);
  assertNothingCreated(repo);
});

test('unknown options are rejected for every command', () => {
  const repo = makeRepo();
  for (const command of ['demo', 'doctor', 'plan', 'start', 'resume', 'status', 'stop', 'report', 'review', 'fix', 'pr', 'keep', 'discard', 'history', 'config', 'audit', 'templates']) {
    assertUserError(cbm([command, '--bogus'], repo), 'Unknown option "--bogus".');
  }
  assertUserError(cbm(['--bogus'], repo), 'Unknown option "--bogus".');
  assertUserError(cbm(['start', 'x', '--untill', '07:00'], repo), 'Unknown option "--untill".');
  assertUserError(cbm(['status', '--diff'], repo), 'Unknown option "--diff".');
  assertNothingCreated(repo);
  assert.equal(cbm(['status', '--help'], repo).code, 0);
  assert.equal(cbm(['--version'], repo).code, 0);
  assert.equal(cbm(['history', '--json'], repo).stdout.trim(), '[]');
});

test('--detach with --focus or --plan is refused before a session is created', () => {
  const repo = makeRepo();
  const plan = join(tempDir('cbm-cli-plan-'), 'plan.json');
  writeFileSync(plan, JSON.stringify({ requirements: [multiplyRequirement] }), 'utf8');
  const script = writeScript({ steps: { R1: [multiplyStep] } });
  assertUserError(cbm(['start', 'add multiply', '--focus', '--detach', '--script', script], repo), '--detach cannot be combined with --plan or --focus.');
  assertUserError(cbm(['start', 'add multiply', '--plan', plan, '--detach', '--script', script], repo), '--detach cannot be combined with --plan or --focus.');
  assertNothingCreated(repo);
  assert.equal(cbm(['history', '--json'], repo).stdout.trim(), '[]');
});

test('audit counts files correctly and says when there is nothing to compare', () => {
  const repo = makeRepo();
  const same = cbm(['audit', '--base', 'main'], repo);
  assert.equal(same.code, 0, same.all);
  assert.match(same.stdout, /main has no commits beyond main, so there is nothing to audit\./);
  assert.match(same.stdout, /0 files,/);
  assert.doesNotMatch(same.stdout, /No weakened checks/);

  git(repo, ['switch', '-q', '-c', 'feature']);
  write(repo, { 'NOTES.md': 'hello\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'notes']);
  const one = cbm(['audit', '--base', 'main'], repo);
  assert.equal(one.code, 0, one.all);
  assert.match(one.stdout, /Change\s+1 file, \+1 \/ -0/);
  assert.match(one.stdout, /No weakened checks/);
});

test('a session with a blocked requirement is reported truthfully and can be resumed, kept and discarded', () => {
  const repo = makeRepo();
  const plan = { requirements: [multiplyRequirement, negateRequirement] };
  const blockedScript = writeScript({
    plan,
    steps: { R1: [multiplyStep], R2: [{ claim: 'blocked', summary: 'Needs a decision.', blocker: 'The sign convention has not been decided.' }] },
  });
  const request = `add a multiply function and a negate function ${'with careful attention to every edge case '.repeat(3)}`.trim();
  const first = cbm(['start', request, '--script', blockedScript], repo);
  assert.match(first.stdout, /NEEDS ATTENTION/, first.all);
  assert.match(first.stdout, /then: cbm resume/);

  const status = cbm(['status'], repo);
  assert.match(status.stdout, /Session\s+\S+\s+finished/);
  assert.match(status.stdout, /1\/2 verified, 1 blocked/);

  const history = cbm(['history'], repo);
  assert.match(history.stdout, /^ {2}! \S+ {2}finished\s+1\/2 verified/m, history.stdout);
  assert.doesNotMatch(history.stdout, /completed/);
  const requestLine = history.stdout.split('\n').find((line) => line.includes('add a multiply function')) ?? '';
  assert.ok(requestLine.trimEnd().endsWith('...'), requestLine);
  assert.ok(requestLine.trim().length <= 80, requestLine);

  const review = cbm(['review'], repo);
  assert.match(review.stdout, /Blocked\. 1 attempt, no evidence recorded, 0 files\./);
  assert.doesNotMatch(review.stdout, /0\/0 evidence/);

  // The advice in the report works: resume reopens the blocked requirement and finishes it.
  const unblockedScript = writeScript({
    steps: { R2: [{ claim: 'complete', summary: 'Added negate.', files: { 'negate.js': 'export function negate(a) {\n  return -a;\n}\n', 'negate.test.js': NEGATE_TEST } }] },
  });
  const resumed = cbm(['resume', '--script', unblockedScript], repo);
  assert.equal(resumed.code, 0, resumed.all);
  assert.match(resumed.stdout, /R2 verified/);
  assert.match(resumed.stdout, /READY FOR REVIEW/);
  assert.match(cbm(['history'], repo).stdout, /^ {2}[+✓] \S+ {2}finished\s+2\/2 verified/m);

  const again = cbm(['resume', '--script', unblockedScript], repo);
  assert.equal(again.code, 0, again.all);
  assert.match(again.stdout, /already finished and has nothing left to do/);

  const sessionId = (JSON.parse(cbm(['history', '--json'], repo).stdout) as Array<{ id: string }>)[0]?.id as string;
  const eventsFile = join(repo, '.codebymorning', 'sessions', sessionId, 'events.jsonl');
  const eventCount = (type: string) =>
    readFileSync(eventsFile, 'utf8')
      .split('\n')
      .filter((line) => line.includes(`"type":"${type}"`)).length;
  const branch = git(repo, ['branch', '--list', 'cbm/*', '--format', '%(refname:short)']);

  const keep = cbm(['keep'], repo);
  assert.match(keep.stdout, /Removed the worktree\. The work is on branch/);
  const keepAgain = cbm(['keep'], repo);
  assert.equal(keepAgain.code, 0);
  assert.match(keepAgain.stdout, /The worktree was already removed\. The work is on branch/);
  assert.equal(eventCount('kept'), 1);
  assert.match(cbm(['status'], repo).stdout, /worktree removed; the branch is kept/);
  const keptReport = JSON.parse(cbm(['report', '--format', 'json'], repo).stdout) as { reproduce: string[]; nextActions: string[] };
  assert.equal(keptReport.reproduce[0], `git switch ${branch}`);

  const prompt = cbm(['discard'], repo);
  assert.equal(prompt.code, 1);
  assert.match(prompt.stdout, /\(2 commits\)/);
  const discard = cbm(['discard', '--yes'], repo);
  assert.match(discard.stdout, /Removed the worktree and deleted/);
  assert.equal(git(repo, ['branch', '--list', 'cbm/*']), '');
  const discardAgain = cbm(['discard', '--yes'], repo);
  assert.equal(discardAgain.code, 0);
  assert.match(discardAgain.stdout, /was already discarded/);
  assert.match(cbm(['keep'], repo).stdout, /was already discarded/);
  assert.equal(eventCount('discarded'), 1);

  assert.match(cbm(['status'], repo).stdout, /deleted by "cbm discard"/);
  assert.match(cbm(['history'], repo).stdout, /\(discarded\)/);
  const report = JSON.parse(cbm(['report', '--format', 'json'], repo).stdout) as { reproduce: string[]; nextActions: string[] };
  assert.deepEqual(report.reproduce, []);
  assert.match(report.nextActions[0] ?? '', /was discarded/);
  assert.ok(!report.nextActions.some((action) => /git diff|cbm pr|cbm resume/.test(action)), report.nextActions.join('\n'));
  assert.doesNotMatch(cbm(['review'], repo).stdout, /git diff|cbm pr/);
  assertUserError(cbm(['pr'], repo), /was discarded, so there is nothing to open a pull request from\./);
  assertUserError(cbm(['resume'], repo), /was discarded, so session \S+ cannot be continued\./);
  assertUserError(cbm(['fix', 'R1', 'try again'], repo), /was discarded, so session \S+ cannot be continued\./);
});

test('history never marks a session with nothing verified as a success', () => {
  const repo = makeRepo();
  const wrong = MULTIPLY.replace('a * b', 'a + b');
  const script = writeScript({
    plan: { requirements: [multiplyRequirement] },
    steps: { R1: [{ claim: 'complete', summary: 'Added multiply. All tests pass.', files: { 'math.js': wrong, 'multiply.test.js': MULTIPLY_TEST } }] },
  });
  const run = cbm(['start', 'add a multiply function', '--script', script], repo);
  assert.match(run.stdout, /NOT COMPLETED/, run.all);
  const history = cbm(['history'], repo);
  assert.match(history.stdout, /^ {2}[x✗] \S+ {2}finished\s+0\/1 verified/m, history.stdout);
  assert.doesNotMatch(history.stdout, /^ {2}[+✓] /m);
  assert.match(cbm(['status'], repo).stdout, /Session\s+\S+\s+finished/);
  const rows = JSON.parse(cbm(['history', '--json'], repo).stdout) as Array<{ state: string; tone: string; status: string }>;
  assert.equal(rows[0]?.state, 'finished');
  assert.equal(rows[0]?.tone, 'bad');
});
