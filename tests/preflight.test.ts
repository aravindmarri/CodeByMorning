import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startCheck } from '../src/core/preflight.js';
import { ClaudeCodeProvider, hasAuthCommand, parseAuthStatus } from '../src/providers/claude-code.js';
import type { RunResult } from '../src/util/proc.js';
import { makeRepo, tempDir } from './helpers.js';

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'cbm.js');

/** Account details a real `claude auth status` prints. None of them may appear in anything CodeByMorning shows. */
const PRIVATE = { email: 'someone.private@example.com', orgName: 'Private Org Name', orgId: 'org-0000-private' };
const FUTURE = new Date(Date.now() + 30 * 24 * 3_600_000).toISOString();

interface FakeMode {
  /** Whether `claude --help` lists the auth command. */
  hasAuth: boolean;
  /** What `claude auth status --json` prints and how it exits. */
  stdout?: string;
  exitCode?: number;
  /** Never answer `claude auth status`. */
  hang?: boolean;
}

const statusJson = (fields: Record<string, unknown>) =>
  `${JSON.stringify({ analyticsDisabled: false, projectsDirectory: '/home/x/.claude/projects', configDirectory: '/home/x/.claude', consoleProfileSignInOffered: false, ...PRIVATE, ...fields }, null, 2)}\n`;

const SIGNED_IN: FakeMode = { hasAuth: true, stdout: statusJson({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', loginExpiresAt: FUTURE }) };
const SIGNED_OUT: FakeMode = { hasAuth: true, exitCode: 1, stdout: statusJson({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty', loginExpiresAt: null }) };

const FAKE = `import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const mode = JSON.parse(readFileSync(join(here, 'mode.json'), 'utf8'));
const args = process.argv.slice(2);
appendFileSync(join(here, 'calls.log'), JSON.stringify(args) + '\\n');
if (args[0] === '--version') {
  process.stdout.write('2.1.332 (Claude Code)\\n');
} else if (args[0] === '--help') {
  process.stdout.write('Usage: claude [options] [command] [prompt]\\n\\nCommands:\\n' + (mode.hasAuth ? '  auth                                  Manage authentication\\n' : '') + '  mcp                                   Configure and manage MCP servers\\n');
} else if (args[0] === 'auth' && args[1] === 'status') {
  if (mode.hang) setTimeout(() => {}, 120000);
  else {
    process.stdout.write(mode.stdout ?? '');
    process.exitCode = mode.exitCode ?? 0;
  }
} else {
  process.stdout.write('the fake claude was called with arguments it does not expect\\n');
  process.exitCode = 3;
}
`;

/**
 * A stand-in for the claude command: a Node script plus the wrapper a shell would start (a .cmd file on
 * Windows, a shell script elsewhere). Every call is recorded in calls.log.
 */
function fakeClaude(mode: FakeMode): { bin: string; dir: string; calls: () => string[][] } {
  const dir = tempDir('cbm-fake-claude-');
  writeFileSync(join(dir, 'claude.mjs'), FAKE, 'utf8');
  writeFileSync(join(dir, 'mode.json'), JSON.stringify(mode), 'utf8');
  let bin: string;
  if (process.platform === 'win32') {
    bin = join(dir, 'claude.cmd');
    writeFileSync(bin, `@echo off\r\n"${process.execPath}" "%~dp0claude.mjs" %*\r\n`, 'utf8');
    // The provider passes a path to cmd.exe only when it is made of characters double quotes protect there.
    bin = bin.replace(/\\/g, '/');
  } else {
    bin = join(dir, 'claude');
    writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/claude.mjs" "$@"\n`, 'utf8');
    chmodSync(bin, 0o755);
  }
  const calls = () => {
    const log = join(dir, 'calls.log');
    return existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string[])
      : [];
  };
  return { bin, dir, calls };
}

function assertNoAccountData(text: string): void {
  for (const value of Object.values(PRIVATE)) assert.ok(!text.includes(value), `account data leaked: ${value}`);
}

function assertNoModelCall(calls: string[][]): void {
  for (const args of calls) assert.ok(!args.includes('-p') && !args.includes('--print'), `a model was started: ${args.join(' ')}`);
}

const result = (stdout: string, extra: Partial<RunResult> = {}): RunResult => ({ exitCode: 0, stdout, stderr: '', output: stdout, timedOut: false, durationMs: 1, ...extra });

test('health: Claude Code is not installed', async () => {
  const health = await new ClaudeCodeProvider(join(tempDir('cbm-no-claude-'), 'claude-missing')).health({ timeoutMs: 20_000 });
  assert.equal(health.available, false);
  assert.match(health.detail, /not found/);
  assert.equal(health.auth, undefined);
  assert.match(startCheck(health).refusal ?? '', /not found/);
});

test('health: installed and signed in', async () => {
  const fake = fakeClaude(SIGNED_IN);
  const health = await new ClaudeCodeProvider(fake.bin).health({ plannedMinutes: 480, timeoutMs: 20_000 });
  assert.equal(health.available, true);
  assert.equal(health.version, '2.1.332 (Claude Code)');
  assert.equal(health.auth?.state, 'signed_in');
  assert.equal(health.auth?.method, 'subscription');
  assert.deepEqual(health.auth?.warnings, []);
  assert.deepEqual(startCheck(health), { warnings: [] });
  assertNoAccountData(JSON.stringify(health));
  assert.deepEqual(fake.calls(), [['--version'], ['--help'], ['auth', 'status', '--json']]);
});

test('health: installed but signed out (exit 1 with JSON)', async () => {
  const fake = fakeClaude(SIGNED_OUT);
  const health = await new ClaudeCodeProvider(fake.bin).health({ timeoutMs: 20_000 });
  assert.equal(health.available, true);
  assert.equal(health.auth?.state, 'signed_out');
  const check = startCheck(health);
  assert.match(check.refusal ?? '', /not signed in/);
  assert.match(check.refusal ?? '', /claude auth login/);
  assertNoAccountData(JSON.stringify(health));
  assertNoModelCall(fake.calls());
});

test('health: a sign-in that has expired or will expire during the session is a warning', async () => {
  const past = new Date(Date.now() - 3_600_000).toISOString();
  const expired = await new ClaudeCodeProvider(
    fakeClaude({ hasAuth: true, stdout: statusJson({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', loginExpiresAt: past }) }).bin,
  ).health({
    plannedMinutes: 60,
    timeoutMs: 20_000,
  });
  assert.equal(expired.auth?.state, 'signed_in');
  assert.equal(expired.auth?.warnings.length, 1);
  assert.match(expired.auth?.warnings[0] ?? '', /expired at .* UTC.*claude auth login/);
  const check = startCheck(expired);
  assert.equal(check.refusal, undefined);
  assert.equal(check.warnings.length, 1);

  const now = new Date('2026-12-18T22:00:00Z');
  const soon = parseAuthStatus(result(statusJson({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', loginExpiresAt: '2026-12-19T01:00:00Z' })), { now, plannedMinutes: 480 });
  assert.match(soon.warnings[0] ?? '', /expires at 2026-12-19 01:00 UTC, before this session's working time ends/);
  const later = parseAuthStatus(result(statusJson({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', loginExpiresAt: '2026-12-19T01:00:00Z' })), { now, plannedMinutes: 60 });
  assert.deepEqual(later.warnings, []);
  const epochMs = parseAuthStatus(result(statusJson({ loggedIn: true, loginExpiresAt: Date.parse('2026-12-18T21:00:00Z') })), { now });
  assert.equal(epochMs.expiresAt, '2026-12-18T21:00:00.000Z');
  assert.match(epochMs.warnings[0] ?? '', /expired/);
});

test('health: an older Claude Code without "auth status" is unknown, and "auth status" is never sent to it', async () => {
  const fake = fakeClaude({ hasAuth: false });
  const health = await new ClaudeCodeProvider(fake.bin).health({ timeoutMs: 20_000 });
  assert.equal(health.available, true);
  assert.equal(health.auth?.state, 'unknown');
  assert.match(health.auth?.detail ?? '', /cannot report its sign-in/);
  assert.deepEqual(fake.calls(), [['--version'], ['--help']]);
  const check = startCheck(health);
  assert.equal(check.refusal, undefined);
  assert.match(check.warnings[0] ?? '', /Run "claude" once/);
});

test('health: output that cannot be read is unknown, not signed out', async () => {
  const fake = fakeClaude({ hasAuth: true, stdout: 'Something went wrong %%% {not json\n' });
  const health = await new ClaudeCodeProvider(fake.bin).health({ timeoutMs: 20_000 });
  assert.equal(health.auth?.state, 'unknown');
  assert.match(health.auth?.detail ?? '', /could not read/);
  assert.equal(startCheck(health).refusal, undefined);
  // An object without a loggedIn flag is no more readable than prose.
  assert.equal(parseAuthStatus(result('{"status":"ok"}')).state, 'unknown');
  assert.equal(parseAuthStatus(result('', { exitCode: null, spawnError: 'spawn EACCES' })).state, 'unknown');
});

test('health: a status command that does not answer in time is unknown', async () => {
  const fake = fakeClaude({ hasAuth: true, hang: true });
  const started = Date.now();
  const health = await new ClaudeCodeProvider(fake.bin).health({ timeoutMs: 4_000 });
  assert.equal(health.available, true);
  assert.equal(health.auth?.state, 'unknown');
  assert.match(health.auth?.detail ?? '', /did not answer in time/);
  assert.ok(Date.now() - started < 60_000);
  assert.equal(startCheck(health).refusal, undefined);
});

test('parseAuthStatus: API key sign-in and third-party providers are named only by category', () => {
  const status = parseAuthStatus(result(statusJson({ loggedIn: true, authMethod: 'api_key', apiProvider: 'bedrock', loginExpiresAt: null })));
  assert.equal(status.state, 'signed_in');
  assert.equal(status.method, 'api_key');
  assert.equal(status.warnings.length, 2);
  assert.match(status.warnings[0] ?? '', /API key/);
  assert.match(status.warnings[1] ?? '', /Amazon Bedrock/);
  const odd = parseAuthStatus(result(statusJson({ loggedIn: true, authMethod: 'something-new', apiProvider: 'custom-gateway-name' })));
  assert.equal(odd.method, 'other');
  assert.match(odd.warnings[0] ?? '', /another model provider/);
  assert.ok(!JSON.stringify(odd).includes('custom-gateway-name'));
  assertNoAccountData(JSON.stringify([status, odd]));
});

test('hasAuthCommand reads the command list of claude --help', () => {
  assert.equal(hasAuthCommand('Commands:\n  agents [options]  Manage background agents\n  auth              Manage authentication\n'), true);
  assert.equal(hasAuthCommand('Commands:\n  mcp   Configure MCP servers\n  doctor   Check health\n                    authentication is wrapped here\n'), false);
});

function cbm(args: string[], cwd: string, bin: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', CBM_CLAUDE_BIN: bin };
  delete env.NODE_TEST_CONTEXT;
  delete env.CBM_SCRIPT;
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env });
  return { code: run.status, stdout: run.stdout, all: `${run.stdout}\n${run.stderr}` };
}

test('cbm doctor reports the sign-in without account details', async () => {
  const repo = await makeRepo();
  const signedIn = fakeClaude(SIGNED_IN);
  const ok = cbm(['doctor', '--json'], repo, signedIn.bin);
  assert.equal(ok.code, 0, ok.all);
  const okItems = (JSON.parse(ok.stdout) as { items: Array<{ label: string; level: string; detail: string }> }).items;
  assert.deepEqual(
    okItems.filter((i) => i.label === 'Sign-in').map((i) => [i.level, i.detail]),
    [['ok', 'Claude Code is signed in with a Claude subscription.']],
  );
  assertNoAccountData(ok.all);

  const signedOut = fakeClaude(SIGNED_OUT);
  const bad = cbm(['doctor'], repo, signedOut.bin);
  assert.equal(bad.code, 1, bad.all);
  assert.match(bad.stdout, /Sign-in\s+Claude Code is installed but not signed in\./);
  assert.match(bad.stdout, /claude auth login/);
  assert.match(bad.stdout, /Not ready/);
  assertNoAccountData(bad.all);
  assertNoModelCall([...signedIn.calls(), ...signedOut.calls()]);
});

test('cbm start refuses to start a session when Claude Code is signed out', async () => {
  const repo = await makeRepo();
  const fake = fakeClaude(SIGNED_OUT);
  const run = cbm(['start', 'Add a subtract function', '--for', '20m'], repo, fake.bin);
  assert.equal(run.code, 1, run.all);
  assert.match(run.all, /not signed in\. No session was started\./);
  assert.match(run.all, /Run "claude auth login" in a terminal, then run this command again\./);
  assert.equal(existsSync(join(repo, '.codebymorning', 'sessions')), false);
  assertNoModelCall(fake.calls());
  assertNoAccountData(run.all);
});

test('cbm start goes on with a warning when the sign-in cannot be checked', async () => {
  const repo = await makeRepo();
  const fake = fakeClaude({ hasAuth: false });
  // --plan with a plan file that does not exist fails after the provider check and before any session work.
  const run = cbm(['start', 'Add a subtract function', '--plan', join(repo, 'missing-plan.json')], repo, fake.bin);
  assert.equal(run.code, 1, run.all);
  assert.match(run.all, /cannot report its sign-in/);
  assert.match(run.all, /Could not read the plan file/);
  assertNoModelCall(fake.calls());
});
