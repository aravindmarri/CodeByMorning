import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluateGuard } from '../src/cli/hook.js';
import { agentBashPatterns, commandAllowed, defaultAllowedCommands } from '../src/core/checks.js';
import { DEFAULT_CONFIG, mergeConfig } from '../src/core/config.js';
import { detect } from '../src/core/detect.js';
import * as git from '../src/core/git.js';
import { buildLedger } from '../src/core/ledger.js';
import { scanScope } from '../src/core/scope.js';
import { ClaudeCodeProvider, guardHookCommand, quoteForCmd, readShim, resolveWindowsCommand } from '../src/providers/claude-code.js';
import { ScriptedProvider } from '../src/providers/scripted.js';
import type { ProviderContext } from '../src/providers/types.js';
import { inlineMarkdown } from '../src/report/markdown.js';
import { holdsSecretValue, looksSecret, scrubEnv, secretValues } from '../src/util/env.js';
import { plainLine, redact, refreshRedactedValues } from '../src/util/redact.js';
import { HookedProvider, SCENARIO, SUB_GOOD, byId, harness, makeRepo, requirement, sh, tempDir, write } from './helpers.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(ROOT, 'bin', 'cbm.js');
const onePlan = { requirements: [requirement('R1', 'sub')] };

/** Replace a worktree's .git file. Git marks it hidden on Windows, where a hidden file cannot be overwritten in place. */
function replaceGitFile(worktree: string, content: string): void {
  rmSync(join(worktree, '.git'), { force: true });
  writeFileSync(join(worktree, '.git'), content, 'utf8');
}

/** A linked worktree of a fresh repository, the way the engine creates one. */
async function makeWorktree(files: Record<string, string> = {}): Promise<{ root: string; worktree: string; base: string }> {
  const root = await makeRepo(files);
  const base = await sh(root, 'git', ['rev-parse', 'HEAD']);
  const worktree = join(tempDir('cbm-wt-'), 'wt');
  await sh(root, 'git', ['worktree', 'add', '-q', '-b', 'cbm/security-test', worktree, base]);
  return { root, worktree, base };
}

// ------------------------------------------------- planned commands

test('a planned command cannot run deploy, publish or release work through a task runner', () => {
  const allowed = defaultAllowedCommands(
    [
      { id: 'test', name: 'Tests', kind: 'test', command: 'npm test' },
      { id: 'lint', name: 'Lint', kind: 'lint', command: 'npm run custom-lint-step' },
    ],
    ['TypeScript', '.NET', 'Python', 'Go', 'Rust', 'Java (Maven)'],
  );
  for (const ok of [
    'npm run test:unit',
    'npm run lint',
    'npm run typecheck',
    'npm run build',
    'pnpm run test -- -t "adds an item"',
    'npm run custom-lint-step',
    'npm run custom-lint-step --quiet',
    'node --test tests/deploy.test.js',
    'node --test tests/reset-password.test.js',
    'npm test -- -t reset',
    'mvn test',
    'mvn -q test -Dtest=CartTest',
    'mvn test verify',
    './gradlew test --tests com.example.CartTest',
    'gradle test check',
    'dotnet test --filter FullyQualifiedName~Cart',
    'dotnet build --nologo',
    'go test -run TestReset ./...',
    'python -m pytest tests/test_cart.py -k reset',
  ]) {
    assert.deepEqual(commandAllowed(ok, allowed), { allowed: true }, ok);
  }
  const rejected: Array<[string, RegExp]> = [
    ['npm run deploy', /package script/],
    ['npm run release', /package script/],
    ['pnpm run publish', /package script/],
    ['npm run db:reset', /package script/],
    ['npm run test:deploy', /package script/],
    ['yarn run semantic-release', /package script/],
    ['yarn run jest', /package script/],
    ['npm run', /authorised command/],
    ['npm run -x deploy', /package script/],
    ['npm run lint deploy', /deploy, publish, release/],
    ['npm test publish', /deploy, publish, release/],
    ['node --test scripts/deploy.js', /deploy, publish, release/],
    ['mvn test deploy', /goal or task/],
    ['mvn -q test deploy', /goal or task/],
    ['mvn test exec:exec', /goal or task/],
    ['mvn test install', /goal or task/],
    ['mvn test -Dexec.executable=npx', /not on the short list/],
    ['mvn test -X', /not on the short list/],
    ['./gradlew test publish', /goal or task/],
    ['gradle test publishToMavenLocal', /goal or task/],
    ['gradle test -t publish', /not on the short list/],
    ['gradle test -g fakehome', /not on the short list/],
    ['dotnet build -t:PublishContainer', /not on the short list/],
    ['dotnet build -t Publish', /not on the short list/],
    ['dotnet build @evil.rsp', /starting with "@"/],
    ['npm test @args.txt', /starting with "@"/],
    ['npm test -t:Publish', /joins a value/],
    ['npm\ntest', /line break/],
    ['npm test\tfoo', /line break/],
  ];
  for (const [command, why] of rejected) {
    const verdict = commandAllowed(command, allowed);
    assert.equal(verdict.allowed, false, command);
    assert.match(verdict.reason ?? '', why, command);
  }
});

test('the implementing agent gets exact forms of task runners, and argument wildcards only for test runners', () => {
  const patterns = agentBashPatterns(['npm test', 'npm run', 'npm run lint', 'yarn run', 'mvn test', 'mvn -q test', './gradlew test', 'node --test', 'go test', 'make verify']);
  for (const expected of [
    'Bash(npm test)',
    'Bash(npm test *)',
    'Bash(npm run lint)',
    'Bash(npm run lint *)',
    'Bash(node --test *)',
    'Bash(go test *)',
    'Bash(mvn test)',
    'Bash(./gradlew test)',
    'Bash(make verify *)',
  ]) {
    assert.ok(patterns.includes(expected), expected);
  }
  for (const refused of ['Bash(npm run)', 'Bash(npm run *)', 'Bash(yarn run *)', 'Bash(mvn test *)', 'Bash(mvn -q test *)', 'Bash(./gradlew test *)']) {
    assert.ok(!patterns.includes(refused), refused);
  }
});

// ------------------------------------------------------- hidden diffs

test('a .gitattributes rule cannot hide a change from the scans or the report', SCENARIO, async () => {
  const { worktree, base } = await makeWorktree();
  write(worktree, {
    '.gitattributes': 'tests/** -diff\n',
    'tests/add.test.js': "import { test } from 'node:test';\ntest.skip('add works', () => {});\n",
    'logo.bin': 'PNG\u0000\u0001\u0002binary-body\u0000\n',
  });
  await git.stageAll(worktree);
  const files = await git.changedFiles(worktree, base);
  const hidden = files.find((f) => f.path === 'tests/add.test.js');
  assert.equal(hidden?.diffSuppressed, true);
  assert.ok((hidden?.added ?? 0) > 0, 'its lines are counted, so size limits still apply');
  const image = files.find((f) => f.path === 'logo.bin');
  assert.equal(image?.binary, true);
  assert.equal(image?.diffSuppressed, undefined);

  assert.match(await git.diffText(worktree, base), /^\+test\.skip\('add works'/m);
  const findings = scanScope({ files, config: mergeConfig({}), requirements: [], manifests: [] });
  assert.ok(findings.some((f) => f.rule === 'diff-suppressed' && f.file === 'tests/add.test.js'));
  assert.ok(findings.some((f) => f.rule === 'protected-path' && f.file === '.gitattributes' && f.revert));
  assert.ok(!findings.some((f) => f.rule === 'diff-suppressed' && f.file === 'logo.bin'));

  await sh(worktree, 'git', ['commit', '-q', '--no-gpg-sign', '--no-verify', '-m', 'change']);
  const head = await sh(worktree, 'git', ['rev-parse', 'HEAD']);
  const full = await git.fullDiff(worktree, base, head);
  assert.match(full, /^\+test\.skip\('add works'/m);
  assert.match(full, /Binary content changed \(not shown\)/);
  assert.ok(!full.includes('binary-body'));
});

// ------------------------------------------------------ ignored files

test('git-ignored files an agent creates are removed and reported; build output is left alone', SCENARIO, async () => {
  const h = await harness({
    files: { '.gitignore': '.env\n*.secret\ndist/\n' },
    plan: onePlan,
    script: { steps: { R1: [{ files: { ...SUB_GOOD, '.env': 'MODE=fake\n', 'notes.secret': 'hidden\n', 'dist/out.js': '// built\n' } }] } },
  });
  const done = await h.run();
  assert.equal(byId(done, 'R1').status, 'verified');
  const cwd = done.workspace?.path as string;
  assert.equal(existsSync(join(cwd, '.env')), false);
  assert.equal(existsSync(join(cwd, 'notes.secret')), false);
  assert.equal(existsSync(join(cwd, 'dist', 'out.js')), true);
  const env = done.findings.find((f) => f.file === '.env');
  assert.equal(env?.rule, 'protected-path');
  assert.equal(env?.severity, 'high');
  const note = done.findings.find((f) => f.file === 'notes.secret');
  assert.equal(note?.rule, 'ignored-file-created');
  assert.equal(note?.resolution, 'reverted');
  assert.ok(!done.findings.some((f) => f.file?.startsWith('dist')));
});

test('ignored entries that existed before the agent ran are not touched', SCENARIO, async () => {
  const { worktree } = await makeWorktree({ '.gitignore': 'local.cache\n' });
  write(worktree, { 'local.cache': 'kept\n' });
  const before = await git.ignoredEntries(worktree);
  assert.deepEqual(before, ['local.cache']);
  write(worktree, { 'node_modules/pkg/index.js': '// installed\n' });
  assert.deepEqual(await git.removeNewIgnored(worktree, before, DEFAULT_CONFIG.protectedPaths), []);
  assert.equal(existsSync(join(worktree, 'local.cache')), true);
});

// --------------------------------------------------- default protection

test('the default protected paths cover git files, assistant configuration and installed dependencies', () => {
  const guard = { worktree: '/repo/.codebymorning/worktrees/s1', protectedPaths: DEFAULT_CONFIG.protectedPaths, allowedPaths: [] };
  const edit = (file: string) => evaluateGuard({ tool_name: 'Write', tool_input: { file_path: `${guard.worktree}/${file}` }, cwd: guard.worktree }, guard);
  for (const file of [
    '.git',
    '.git/config',
    '.gitattributes',
    'packages/a/.gitattributes',
    '.husky/pre-commit',
    '.claude/settings.json',
    'packages/a/.claude/settings.local.json',
    '.mcp.json',
    'CLAUDE.md',
    'docs/AGENTS.md',
    'node_modules/jest/bin/jest.js',
    'packages/a/node_modules/x/index.js',
    '.venv/lib/site.py',
    '.env',
    '.github/workflows/ci.yml',
  ]) {
    assert.match(edit(file) ?? '', /protected/, file);
  }
  for (const file of ['src/app.js', 'tests/app.test.js', 'docs/guide.md', 'git/notes.txt', 'src/claude.md.txt']) {
    assert.equal(edit(file), undefined, file);
  }
  assert.ok(mergeConfig({ protectedPaths: ['infra/**'] }).protectedPaths.includes('.git'), 'user patterns add to the defaults');
});

// ------------------------------------------------------ the .git file

test('a rewritten worktree .git file stops every git command there', SCENARIO, async () => {
  const { worktree, base } = await makeWorktree();
  assert.doesNotThrow(() => git.assertGitFileIntact(worktree));
  const original = readFileSync(join(worktree, '.git'), 'utf8');
  const marker = join(worktree, 'ran.txt');
  write(worktree, {
    'fake/HEAD': 'ref: refs/heads/x\n',
    'fake/config': '[core]\n\trepositoryformatversion = 0\n\tfsmonitor = "echo ran > ran.txt; false"\n',
    'fake/objects/keep': '',
    'fake/refs/heads/keep': '',
  });
  replaceGitFile(worktree, 'gitdir: ./fake\n');
  assert.throws(() => git.assertGitFileIntact(worktree), git.WorktreeTamperedError);
  await assert.rejects(git.stageAll(worktree), /\.git file/);
  await assert.rejects(git.status(worktree), /\.git file/);
  assert.equal(existsSync(marker), false, 'the planted configuration never ran');

  replaceGitFile(worktree, original);
  await git.stageAll(worktree);
  assert.ok((await git.changedFiles(worktree, base)).some((f) => f.path === 'fake/HEAD'));
});

test('state-changing git commands refuse a directory that is not a linked worktree', SCENARIO, async () => {
  const root = await makeRepo();
  const head = await sh(root, 'git', ['rev-parse', 'HEAD']);
  await assert.rejects(git.resetHard(root, head), git.WorktreeTamperedError);
  await assert.rejects(git.stageAll(join(root, 'src')), git.WorktreeTamperedError);
});

test('a session whose .git file is rewritten pauses with a critical finding', SCENARIO, async () => {
  const h = await harness({ plan: onePlan, script: { steps: { R1: [{ files: SUB_GOOD }] } } });
  const provider = new HookedProvider(new ScriptedProvider({ steps: { R1: [{ files: SUB_GOOD }] } }), (_input, ctx) => {
    mkdirSync(join(ctx.cwd, 'fake'), { recursive: true });
    replaceGitFile(ctx.cwd, 'gitdir: ./fake\n');
  });
  const done = await h.run({ provider });
  assert.equal(done.status, 'paused');
  assert.match(done.pauseDetail ?? '', /\.git file/);
  const finding = done.findings.find((f) => f.rule === 'worktree-git-file-changed');
  assert.equal(finding?.severity, 'critical');
  assert.equal(byId(done, 'R1').commits.length, 0);
});

test('engine git ignores repository settings that start programs, and does not pass credentials on', SCENARIO, async () => {
  const root = await makeRepo();
  await sh(root, 'git', ['config', 'core.fsmonitor', 'echo ran > fsmonitor-ran.txt; false']);
  await sh(root, 'git', ['config', 'alias.probe', '!echo "probe:${FAKE_ENGINE_API_TOKEN:-unset}"']);
  process.env.FAKE_ENGINE_API_TOKEN = 'fake-value-not-a-real-credential';
  try {
    await git.status(root);
    assert.equal(existsSync(join(root, 'fsmonitor-ran.txt')), false);
    assert.equal((await git.git(root, ['probe'])).stdout.trim(), 'probe:unset');
  } finally {
    delete process.env.FAKE_ENGINE_API_TOKEN;
  }
});

// --------------------------------------------------------- guard hook

test('the guard hook command quotes its paths and refuses ones no quoting can protect', () => {
  assert.equal(
    guardHookCommand('C:\\Users\\dev\\My Project\\.codebymorning\\sessions\\s1', 'C:\\Program Files (x86)\\nodejs\\node.exe', 'C:\\tools\\cbm\\bin\\cbm.js'),
    '"C:/Program Files (x86)/nodejs/node.exe" "C:/tools/cbm/bin/cbm.js" hook guard "C:/Users/dev/My Project/.codebymorning/sessions/s1"',
  );
  for (const bad of ['/home/dev/$(id)/s1', '/home/dev/a"b/s1', '/home/dev/a`b`/s1', 'C:/Users/dev/100%/s1', '/home/dev/a;b/s1', "/home/dev/it's/s1", '/home/dev/a&b/s1']) {
    assert.throws(() => guardHookCommand(bad, '/usr/bin/node', '/opt/cbm/bin/cbm.js'), /cannot be passed safely/, bad);
  }
  assert.throws(() => guardHookCommand('/home/dev/s1', '/usr/bin/no$de', '/opt/cbm/bin/cbm.js'), /cannot be passed safely/);
});

test('every failure of the guard hook blocks the tool call', () => {
  const call = (args: string[], input: string) => spawnSync(process.execPath, [CLI, 'hook', ...args], { input, encoding: 'utf8' });
  const push = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin HEAD' } });

  const noRules = call(['guard', join(tempDir('cbm-hook-'), 'missing')], push);
  assert.equal(noRules.status, 2);
  assert.match(noRules.stdout, /"permissionDecision":"deny"/);
  assert.match(noRules.stderr, /denied/);

  const dir = tempDir('cbm-hook-');
  writeFileSync(join(dir, 'guard.json'), JSON.stringify({ worktree: dir, protectedPaths: DEFAULT_CONFIG.protectedPaths, allowedPaths: [] }), 'utf8');
  assert.equal(call(['guard', dir], 'not json').status, 2);
  assert.equal(call(['unknown'], push).status, 2);

  const denied = call(['guard', dir], push);
  assert.equal(denied.status, 0);
  assert.match(denied.stdout, /"permissionDecision":"deny"/);
  const allowed = call(['guard', dir], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test' } }));
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stdout, '');
});

test('the provider tests the guard before starting an assistant and reports one that does not work', SCENARIO, async () => {
  const config = mergeConfig({});
  const context = (sessionDir: string): ProviderContext => ({ cwd: sessionDir, sessionDir, timeoutMs: 30_000, session: { config } as ProviderContext['session'] });

  const working = tempDir('cbm-guard-');
  writeFileSync(join(working, 'guard.json'), JSON.stringify({ worktree: working, protectedPaths: config.protectedPaths, allowedPaths: [] }), 'utf8');
  assert.equal(await new ClaudeCodeProvider('claude-not-used').verifyGuard(context(working)), undefined);

  const broken = tempDir('cbm-guard-');
  assert.match((await new ClaudeCodeProvider('claude-not-used').verifyGuard(context(broken))) ?? '', /guard did not work/);

  const unsafe = join(tempDir('cbm-guard-'), 'a;b');
  mkdirSync(unsafe, { recursive: true });
  assert.match((await new ClaudeCodeProvider('claude-not-used').verifyGuard(context(unsafe))) ?? '', /cannot be passed safely/);
});

// ------------------------------------------------- redaction and env

test('credential-shaped text is redacted in full, and ordinary code is left readable', () => {
  const key = ['-----BEGIN OPENSSH PRIVATE KEY-----', 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB', 'AAAAMwAAAAtzc2gtZWQyNTUxOQAAACD', '-----END OPENSSH PRIVATE KEY-----'].join('\n');
  const redactedKey = redact(`before\n${key}\nafter`);
  assert.equal(redactedKey, 'before\n[REDACTED]\nafter');
  assert.equal(redact('-----BEGIN RSA PRIVATE KEY-----\nMIIEfakefakefake'), '[REDACTED]', 'a block cut off before its end line is still removed');

  assert.equal(redact('postgres://app:fakePassw0rd99@db.internal:5432/app'), 'postgres://app:[REDACTED]@db.internal:5432/app');
  assert.equal(redact('Authorization: Bearer abcdefghijklmnop0123456789'), 'Authorization: Bearer [REDACTED]');
  assert.equal(redact('password=fakehunter2fakehunter2'), 'password=[REDACTED]');
  assert.equal(redact('DB_PASSWORD=fake0000value\nAPI_TOKEN: fake1111value'), 'DB_PASSWORD=[REDACTED]\nAPI_TOKEN: [REDACTED]');
  assert.equal(redact(`aws_secret_access_key = ${'fAkE0'.repeat(8)}`), 'aws_secret_access_key = [REDACTED]');

  for (const plain of [
    'const token = getToken(request);',
    'password: string;',
    'if (token === undefined) return;',
    'https://example.com:8080/path',
    'Bearer authentication is required',
    'git@github.com:owner/repo.git',
    'tokens=tokens.filter(Boolean)',
    'secret_key: config.secretKey,',
  ]) {
    assert.equal(redact(plain), plain, plain);
  }
});

test('more credential-named variables are scrubbed, and their values are redacted wherever they appear', () => {
  const fake = (label: string) => `fake-${label}-value-000`;
  const names = [
    'PGPASSWORD',
    'MYSQL_PWD',
    'DATABASE_URL',
    'REDIS_URL',
    'SENTRY_DSN',
    'GH_PAT',
    'AZURE_DEVOPS_EXT_PAT',
    'SLACK_WEBHOOK_URL',
    'CONNECTIONSTRINGS__DEFAULT',
    'NPM_TOKEN',
    'SSH_AUTH_SOCK',
    'KUBECONFIG',
  ];
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin', HOME: '/home/dev', PWD: '/work', OLDPWD: '/work/old', GIT_AUTHOR_NAME: 'Dev', LANG: 'C', KEPT_API_KEY: fake('kept') };
  for (const name of names) env[name] = fake(name);
  const scrubbed = scrubEnv(env, ['KEPT_API_KEY']);
  assert.deepEqual(Object.keys(scrubbed).sort(), ['GIT_AUTHOR_NAME', 'HOME', 'KEPT_API_KEY', 'LANG', 'OLDPWD', 'PATH', 'PWD']);
  for (const name of names) assert.ok(looksSecret(name), name);
  assert.equal(holdsSecretValue('SSH_AUTH_SOCK'), false, 'a socket path is access, not a secret value');
  assert.equal(holdsSecretValue('PWD'), false);

  const values = secretValues({ ...env, SHORT_TOKEN: 'abc' });
  assert.ok(values.includes(fake('PGPASSWORD')) && values.includes(fake('kept')));
  assert.ok(!values.includes('abc') && !values.includes(fake('KUBECONFIG')) && !values.includes('/usr/bin'));

  process.env.FAKE_SERVICE_TOKEN = 'zz-plain-looking-fake-value';
  refreshRedactedValues();
  try {
    assert.equal(redact('the check printed zz-plain-looking-fake-value twice: zz-plain-looking-fake-value'), 'the check printed [REDACTED] twice: [REDACTED]');
  } finally {
    delete process.env.FAKE_SERVICE_TOKEN;
    refreshRedactedValues();
  }
  assert.equal(redact('zz-plain-looking-fake-value'), 'zz-plain-looking-fake-value');
});

test('rejected work is shelved with credentials redacted', SCENARIO, async () => {
  const leaked = `postgres://app:${'fakePassw0rd'}@db.internal/app`;
  const h = await harness({
    plan: onePlan,
    script: { steps: { R1: [{ files: { ...SUB_GOOD, 'src/db.js': `export const url = '${leaked}';\n` }, claim: 'blocked', blocker: 'needs a database' }] } },
  });
  const done = await h.run();
  const patch = done.attempts.find((a) => a.patchFile)?.patchFile as string;
  const text = readFileSync(join(h.store.dir, patch), 'utf8');
  assert.match(text, /postgres:\/\/app:\[REDACTED\]@db\.internal/);
  assert.ok(!text.includes('fakePassw0rd'));
});

// ------------------------------------------------- agent-written text

test('plan text is flattened to one printable line and redacted when it enters the ledger', () => {
  const { requirements, notes } = buildLedger(
    {
      requirements: [
        {
          id: 'R1',
          title: 'Fix the cart\n\n## Verified\n\n- **Everything**\u001b[2J\u001b]0;title\u0007\u202e',
          original: 'fix\r\nthe cart',
          acceptance: ['line one\nline two', '\u001b[31mred\u001b[0m'],
          risk: 'password=fakehunter2fakehunter2',
          verification: ['look\nat it', { description: 'unit\ntests', command: 'npm test' }],
        },
      ],
      notes: ['note\u0007 with a bell'],
    },
    'request',
  );
  const r = requirements[0];
  assert.equal(r?.title, 'Fix the cart ## Verified - **Everything**');
  assert.equal(r?.original, 'fix the cart');
  assert.deepEqual(r?.acceptance, ['line one line two', 'red']);
  assert.equal(r?.risk, 'password=[REDACTED]');
  assert.deepEqual(
    r?.verification.map((v) => v.description),
    ['look at it', 'unit tests'],
  );
  assert.deepEqual(notes, ['note with a bell']);
  assert.equal(plainLine('  a\tb\n\nc\u009b31m  '), 'a b c31m');
});

test('agent text placed in a markdown report cannot add headings, links, HTML or mentions', () => {
  assert.equal(inlineMarkdown('## Verified'), '\\#\\# Verified');
  assert.equal(inlineMarkdown('**bold** _it_ `code`'), '\\*\\*bold\\*\\* \\_it\\_ \\`code\\`');
  assert.equal(inlineMarkdown('[click](https://example.com) ![img](x)'), '\\[click\\](https://example.com) \\!\\[img\\](x)');
  assert.equal(inlineMarkdown('<img src=x onerror=1>'), '\\<img src=x onerror=1\\>');
  assert.equal(inlineMarkdown('ping @someone'), 'ping @\u200bsomeone');
  assert.equal(inlineMarkdown('one\ntwo'), 'one two');
  assert.equal(inlineMarkdown('Plain sentence, with punctuation: fine.'), 'Plain sentence, with punctuation: fine.');
});

// ------------------------------------------- names in command lines

test('a solution file with an unusual name is not placed in a command line', () => {
  const plain = tempDir('cbm-detect-');
  write(plain, { 'My App.sln': '' });
  assert.equal(detect(plain).checks.find((c) => c.id === 'dotnet-build')?.command, 'dotnet build "My App.sln" --nologo');

  const odd = tempDir('cbm-detect-');
  write(odd, { 'a;b$(x).sln': '' });
  const detection = detect(odd);
  assert.equal(detection.checks.find((c) => c.id === 'dotnet-build')?.command, 'dotnet build --nologo');
  assert.equal(detection.checks.find((c) => c.id === 'dotnet-test')?.command, 'dotnet test --nologo');
  assert.ok(detection.notes.some((n) => /unusual name/.test(n)));
});

test('arguments are passed to a Windows command wrapper without shell quoting, or not at all', () => {
  assert.equal(quoteForCmd('--output-format'), '--output-format');
  assert.equal(quoteForCmd('Bash(npm test *)'), '"Bash(npm test *)"');
  assert.equal(quoteForCmd('a&b'), '"a&b"');
  assert.equal(quoteForCmd(''), '""');
  for (const bad of ['Bash(dotnet build "My App.sln")', '%PATH%', 'a!b', 'line\nbreak']) assert.equal(quoteForCmd(bad), undefined, bad);

  const dir = tempDir('cbm-shim-');
  const npmWrapper = (target: string) =>
    `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`;
  write(dir, {
    'bin/tool.cmd': npmWrapper('node_modules\\tool\\cli.js'),
    'bin/node_modules/tool/cli.js': '',
    'bin/spaced.cmd': npmWrapper('node_modules\\@scope\\my tool\\bin\\run.mjs'),
    'bin/node_modules/@scope/my tool/bin/run.mjs': '',
    'bin/older.cmd': '@"%~dp0\\node_modules\\older\\index.js" %*\r\n',
    'bin/node_modules/older/index.js': '',
    'bin/up.cmd': npmWrapper('..\\pkg\\cli.cjs'),
    'pkg/cli.cjs': '',
    'bin/wrapped-exe.cmd': '@"%~dp0\\node_modules\\nat\\nat.exe" %*\r\n',
    'bin/node_modules/nat/nat.exe': '',
    'bin/drive.cmd': '@"%~dp0\\C:\\elsewhere\\cli.js" %*\r\n',
    'bin/broken.cmd': npmWrapper('node_modules\\gone\\cli.js'),
    'bin/native.exe': '',
  });
  const bin = join(dir, 'bin');
  const env = { PATH: bin };
  const node = (...segments: string[]) => ({ command: process.execPath, prefix: [join(...segments)] });
  assert.deepEqual(resolveWindowsCommand('tool', env), node(bin, 'node_modules', 'tool', 'cli.js'));
  assert.deepEqual(resolveWindowsCommand('spaced', env), node(bin, 'node_modules', '@scope', 'my tool', 'bin', 'run.mjs'));
  assert.deepEqual(resolveWindowsCommand('older', env), node(bin, 'node_modules', 'older', 'index.js'));
  assert.deepEqual(resolveWindowsCommand('up', env), node(dir, 'pkg', 'cli.cjs'));
  assert.deepEqual(resolveWindowsCommand('wrapped-exe', env), { command: join(bin, 'node_modules', 'nat', 'nat.exe'), prefix: [] });
  assert.deepEqual(resolveWindowsCommand('native', env), { command: join(bin, 'native.exe'), prefix: [] });
  assert.equal(resolveWindowsCommand('drive', env), undefined, 'a wrapper target with a drive letter is not followed');
  assert.equal(resolveWindowsCommand('broken', env), undefined, 'a wrapper whose target is missing is not used');
  assert.equal(resolveWindowsCommand('absent', env), undefined);
  assert.equal(resolveWindowsCommand(join(bin, 'tool.cmd'), env), undefined, 'an explicit path is used as given');
  assert.deepEqual(readShim(join(bin, 'tool.cmd')), ['node_modules', 'tool', 'cli.js'], 'a Windows wrapper reads the same on every platform');
});
