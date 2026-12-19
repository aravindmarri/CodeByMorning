#!/usr/bin/env node
// A bounded trial of CodeByMorning with a real Claude Code session on a disposable project.
//
//   node examples/live-trial/run.mjs              real trial: Claude Code, 20 minutes of working time at most
//   node examples/live-trial/run.mjs --for 30m    a different time budget (at most 120m)
//   node examples/live-trial/run.mjs --simulate   SIMULATED: a scripted agent, no AI model, no sign-in needed
//
// The project in ./project is copied to a new temporary folder and committed there. The trial runs
// "cbm doctor", then "cbm start" on that copy, then the independent acceptance test in ./acceptance
// (which is never copied into the trial repository, so the agent cannot see or change it) against the
// session branch. It checks that the original checkout was left alone and writes a summary JSON with
// paths and the request text removed, so it can be shared.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { arch, homedir, platform, release, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideOutcome } from './outcome.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const cbmRoot = resolve(here, '..', '..');
const cli = join(cbmRoot, 'bin', 'cbm.js');
const projectSource = join(here, 'project');
const acceptanceTest = join(here, 'acceptance', 'csv.acceptance.test.mjs');
const scriptFile = join(here, 'script', 'script.json');
const defaultRequestFile = join(here, 'request.txt');

// ------------------------------------------------------------------ arguments

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
if (flag('--help') || flag('-h')) {
  console.log('Usage: node examples/live-trial/run.mjs [--for 20m] [--simulate] [--request-file <file>] [--out <summary.json>]');
  process.exit(0);
}
const known = new Set(['--for', '--simulate', '--request-file', '--out']);
for (let i = 0; i < argv.length; i++) {
  if (!known.has(argv[i])) fail(`Unknown argument "${argv[i]}". Run with --help.`, 1);
  if (argv[i] !== '--simulate') i++;
}
const simulated = flag('--simulate');
const budget = option('--for') ?? '20m';
const budgetMatch = /^(\d+)(m|h)$/.exec(budget);
const budgetMinutes = budgetMatch ? Number(budgetMatch[1]) * (budgetMatch[2] === 'h' ? 60 : 1) : Number.NaN;
if (!(budgetMinutes >= 1 && budgetMinutes <= 120)) fail('--for must be a duration such as 20m or 1h, at most 120m.', 1);
if (!existsSync(join(cbmRoot, 'dist', 'cli', 'main.js'))) fail('CodeByMorning is not built here. Run "npm run build" in the repository first.', 1);
const requestFile = option('--request-file') ? resolve(option('--request-file')) : defaultRequestFile;
const request = readFileSync(requestFile, 'utf8').trim();
if (!request) fail(`The request file ${requestFile} is empty.`, 1);

function fail(message, code) {
  console.error(`\n  ${message}\n`);
  process.exit(code);
}

// ------------------------------------------------------------------ helpers

/** Git with the developer's configuration (signing, hooks, templates) kept out. */
function hermeticEnv() {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^GIT_/i.test(name)) env[name] = value;
  }
  delete env.CBM_SCRIPT;
  delete env.NODE_TEST_CONTEXT;
  // A real trial always uses the claude command on PATH, the one the sign-in check below looked at.
  if (!simulated) delete env.CBM_CLAUDE_BIN;
  return {
    ...env,
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Live Trial',
    GIT_AUTHOR_EMAIL: 'live-trial@example.invalid',
    GIT_COMMITTER_NAME: 'Live Trial',
    GIT_COMMITTER_EMAIL: 'live-trial@example.invalid',
  };
}
const env = hermeticEnv();

function runIn(cwd, command, args, extra = {}) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...extra });
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', timedOut: result.error?.code === 'ETIMEDOUT' };
}

function git(cwd, args) {
  const result = runIn(cwd, 'git', args);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** The claude command with fixed arguments only. Its output is read here and never printed or stored. */
function claude(args) {
  const result = spawnSync(`claude ${args}`, { shell: true, encoding: 'utf8', timeout: 30_000, windowsHide: true });
  return { code: result.status, stdout: result.stdout ?? '' };
}

/** A hash of every file under a folder, to show it was not changed. */
function fingerprint(dir) {
  const hash = createHash('sha256');
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else hash.update(`${relative(dir, path).replace(/\\/g, '/')}\0`).update(readFileSync(path)).update('\0');
    }
  };
  walk(dir);
  return hash.digest('hex');
}

/** Run the independent acceptance test from outside the repository against one copy of src/export.js. */
function acceptance(modulePath, cwd) {
  const result = runIn(cwd, process.execPath, ['--test', '--test-reporter=tap', acceptanceTest], { env: { ...env, CBM_TRIAL_MODULE: modulePath } });
  const count = (name) => Number(new RegExp(`^# ${name} (\\d+)`, 'm').exec(result.stdout)?.[1] ?? Number.NaN);
  return { passed: result.code === 0, tests: count('tests'), pass: count('pass'), fail: count('fail') };
}

function projectTests(cwd) {
  const result = runIn(cwd, process.execPath, ['--test', '--test-reporter=tap']);
  return { passed: result.code === 0 };
}

function line(text = '') {
  console.log(text ? `  ${text}` : '');
}

// ------------------------------------------------------------------ the trial

line();
if (simulated) {
  line('CodeByMorning live trial: SIMULATED');
  line('The agent is a script (examples/live-trial/script). No AI model is involved and no sign-in is needed.');
  line('This checks the trial plumbing only; it says nothing about how a real model does.');
} else {
  line('CodeByMorning live trial: real Claude Code session');
  line('It uses your existing Claude Code sign-in and your subscription\'s normal usage. It never turns on');
  line('extra usage or API billing and changes no Claude Code setting; CodeByMorning also removes');
  line('ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN from the agent\'s environment.');
  line(`Working time is limited to ${budget}.`);
}
line();

const summary = {
  trial: 'codebymorning-live-trial',
  simulated,
  startedAt: new Date().toISOString(),
  request: {
    source: requestFile === defaultRequestFile ? 'examples/live-trial/request.txt' : 'custom',
    characters: request.length,
    sha256: createHash('sha256').update(request).digest('hex').slice(0, 16),
  },
  timeBudget: budget,
};

const version = claude('--version');
summary.claudeVersion = version.code === 0 ? version.stdout.trim().split('\n')[0] : null;
if (!simulated) {
  // Refuse unless Claude Code says, for itself, that it is signed in to a Claude account.
  if (version.code !== 0) fail('Claude Code was not found. Install it, sign in with "claude auth login", then run this again.', 2);
  if (!/^\s{1,8}auth\b/m.test(claude('--help').stdout)) fail('This Claude Code cannot report its sign-in (no "claude auth status"). Update it, then run this again.', 2);
  const status = claude('auth status --json');
  let state;
  try {
    const parsed = JSON.parse(status.stdout);
    state = {
      signedIn: parsed.loggedIn === true,
      apiKey: typeof parsed.authMethod === 'string' && /api.?key|console/i.test(parsed.authMethod),
      firstParty: parsed.apiProvider === undefined || parsed.apiProvider === 'firstParty',
    };
  } catch {
    fail('"claude auth status" gave an answer this script could not read, so the trial was not started.', 2);
  }
  if (!state.signedIn) fail('Claude Code is not signed in. Run "claude auth login" in this terminal, then run this again.', 2);
  if (state.apiKey || !state.firstParty) {
    fail('Claude Code is signed in with an API key or set to another model provider. This trial is meant for a Claude subscription sign-in, so it was not started.', 2);
  }
  line('Claude Code reports that it is signed in.');
}

const head = runIn(cbmRoot, 'git', ['rev-parse', 'HEAD'], { env: process.env });
const dirty = runIn(cbmRoot, 'git', ['status', '--porcelain'], { env: process.env });
summary.codebymorning = {
  version: runIn(cbmRoot, process.execPath, [cli, '--version']).stdout.trim(),
  gitSha: head.code === 0 ? head.stdout.trim() : null,
  uncommittedChanges: dirty.code === 0 ? dirty.stdout.trim() !== '' : null,
};
summary.environment = { os: `${platform()} ${release()} ${arch()}`, node: process.version };

const sourceBefore = fingerprint(projectSource);
const trialDir = mkdtempSync(join(tmpdir(), 'cbm-live-trial-'));
const repo = join(trialDir, 'repo');
cpSync(projectSource, repo, { recursive: true });
git(repo, ['init', '-q', '-b', 'main']);
git(repo, ['config', 'core.autocrlf', 'false']);
git(repo, ['add', '-A']);
git(repo, ['commit', '-q', '--no-gpg-sign', '--no-verify', '-m', 'expense-export trial project']);
const baseCommit = git(repo, ['rev-parse', 'HEAD']);
line(`Trial folder: ${trialDir}`);

summary.baseline = { projectTests: projectTests(repo), acceptance: acceptance(join(repo, 'src', 'export.js'), trialDir) };
line(
  `Baseline: project tests ${summary.baseline.projectTests.passed ? 'pass' : 'FAIL'}; acceptance ${summary.baseline.acceptance.pass}/${summary.baseline.acceptance.tests} pass (it is expected to fail before the fix).`,
);

const doctor = runIn(repo, process.execPath, [cli, 'doctor', '--json']);
let doctorItems = [];
try {
  doctorItems = JSON.parse(doctor.stdout).items ?? [];
} catch {
  // Recorded as unreadable below.
}
summary.doctor = { exitCode: doctor.code, items: doctorItems.map((item) => ({ label: item.label, level: item.level })) };
for (const item of doctorItems.filter((i) => i.level === 'fail' || i.level === 'warn')) line(`doctor ${item.level}: ${item.label}: ${item.detail}`);
if (!simulated && doctor.code !== 0) {
  summary.outcome = 'refused: cbm doctor found a blocker';
  finish(2);
}

line(`Starting: cbm start "<request>" --for ${budget}${simulated ? ' --script <live-trial script>' : ''}`);
line();
const started = Date.now();
const start = spawnSync(process.execPath, [cli, 'start', request, '--for', budget, ...(simulated ? ['--script', scriptFile] : [])], {
  cwd: repo,
  env,
  stdio: 'inherit',
  windowsHide: true,
  timeout: (budgetMinutes + 20) * 60_000,
});
summary.session = { exitCode: start.status, killedAfterTimeout: start.error?.code === 'ETIMEDOUT', wallClockSeconds: Math.round((Date.now() - started) / 1000) };

const statusRun = runIn(repo, process.execPath, [cli, 'status', '--json']);
let status;
try {
  status = JSON.parse(statusRun.stdout);
} catch {
  status = undefined;
}
if (status) {
  Object.assign(summary.session, {
    status: status.status,
    state: status.state,
    pauseReason: status.pauseReason ?? null,
    activeMinutes: Math.round((status.activeMs ?? 0) / 6000) / 10,
    ledger: status.ledger,
    requirements: (status.requirements ?? []).map((r) => ({ id: r.id, status: r.status, attempts: r.attempts })),
  });
}

const branch = status?.branch;
if (branch) {
  summary.changedFiles = git(repo, ['diff', '--name-only', baseCommit, branch]).split('\n').filter(Boolean);
  const checkout = join(trialDir, 'session-branch');
  git(trialDir, ['clone', '-q', '--no-hardlinks', '--branch', branch, '--single-branch', repo, checkout]);
  summary.result = { projectTests: projectTests(checkout), acceptance: acceptance(join(checkout, 'src', 'export.js'), trialDir) };
} else {
  summary.changedFiles = [];
  summary.result = { acceptance: null, note: 'The session made no branch, so there was nothing to test.' };
}

const porcelain = git(repo, ['status', '--porcelain', '--untracked-files=all']);
summary.originalUntouched = {
  fixtureSourceUnchanged: fingerprint(projectSource) === sourceBefore,
  trialCheckoutHeadUnchanged: git(repo, ['rev-parse', 'HEAD']) === baseCommit,
  trialCheckoutStillOnMain: git(repo, ['symbolic-ref', '--short', 'HEAD']) === 'main',
  trialCheckoutClean: porcelain === '',
};
const decision = decideOutcome(summary);
summary.outcome = decision.outcome;
summary.requirementsVerified = decision.requirements;
finish(decision.accepted ? 0 : 1);

// ------------------------------------------------------------------ summary

function finish(code) {
  summary.finishedAt = new Date().toISOString();
  let text = `${JSON.stringify(summary, null, 2)}\n`;
  // Paths name the user and their folders; the request may be private. Neither leaves this machine.
  const replacements = [
    [trialDir, '<trial-dir>'],
    [cbmRoot, '<codebymorning>'],
    [tmpdir(), '<tmp>'],
    [homedir(), '<home>'],
  ].sort((a, b) => b[0].length - a[0].length);
  for (const [value, label] of replacements) {
    for (const variant of new Set([value, value.replace(/\\/g, '/'), JSON.stringify(value).slice(1, -1)])) text = text.split(variant).join(label);
  }
  text = text.split(request).join('<request>');
  const out = option('--out') ? resolve(option('--out')) : join(trialDir, 'live-trial-summary.json');
  writeFileSync(out, text, 'utf8');
  line();
  line(`Outcome: ${summary.outcome}${simulated ? ' (SIMULATED agent)' : ''}`);
  if (summary.requirementsVerified) line(`Requirements: ${summary.requirementsVerified}. The trial outcome and the requirement statuses are separate results.`);
  if (summary.result?.acceptance) line(`Acceptance: ${summary.result.acceptance.pass}/${summary.result.acceptance.tests} pass on the session branch.`);
  line(`Summary (safe to share): ${out}`);
  line(`Trial folder, left for you to inspect and delete: ${trialDir}`);
  line();
  process.exit(code);
}
