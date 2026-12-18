import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(ROOT, 'bin', 'cbm.js');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const json = (path: string) => JSON.parse(read(path)) as Record<string, unknown>;

function cbm(args: string[], cwd: string = ROOT, input?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  // A nested node:test context would change how child test runs report.
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env, ...(input !== undefined ? { input } : {}) });
}

/** `---` delimited frontmatter as flat key/value pairs (enough for SKILL.md). */
function frontmatter(text: string): Record<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r/g, ''));
  assert.ok(match, 'frontmatter block is present');
  const fields: Record<string, string> = {};
  for (const line of (match[1] as string).split('\n')) {
    const pair = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (pair) fields[pair[1] as string] = (pair[2] as string).replace(/^"|"$/g, '');
  }
  return fields;
}

function markdownFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (['node_modules', '.git', '.build', 'dist', '.codebymorning'].includes(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) markdownFiles(full, found);
    else if (entry.endsWith('.md')) found.push(full);
  }
  return found;
}

test('every manifest carries the same version', () => {
  const version = json('package.json').version;
  assert.match(String(version), /^\d+\.\d+\.\d+$/);
  assert.equal(json('.claude-plugin/plugin.json').version, version);
  const marketplace = json('.claude-plugin/marketplace.json') as { plugins: Array<{ version: string }> };
  assert.equal(marketplace.plugins[0]?.version, version);
  assert.match(read('skills/codebymorning/SKILL.md'), new RegExp(`version: "${version}"`));
  assert.match(read('CHANGELOG.md'), new RegExp(`^## \\[${version}\\]`, 'm'));
  assert.equal(cbm(['--version']).stdout.trim(), version);
});

test('the npm package carries what the CLI needs at run time, and nothing from development', () => {
  const pkg = json('package.json') as {
    bin: Record<string, string>;
    repository: { url: string };
    bugs: { url: string };
    homepage: string;
    license: string;
    engines: { node: string };
    publishConfig: { access: string };
    dependencies?: Record<string, string>;
  };
  assert.deepEqual(Object.keys(pkg.bin).sort(), ['cbm', 'codebymorning']);
  for (const target of Object.values(pkg.bin)) assert.ok(existsSync(join(ROOT, target)), `${target} exists`);
  assert.match(pkg.repository.url, /github\.com\/aravindmarri\/CodeByMorning/);
  assert.ok(pkg.bugs.url && pkg.homepage && pkg.license === 'MIT' && pkg.engines.node);
  assert.equal(pkg.publishConfig.access, 'public');
  assert.equal(pkg.dependencies, undefined, 'no runtime dependencies');

  // `npm pack --dry-run --json` lists exactly what would be published. A shell
  // is needed on Windows, where npm is a .cmd script; the arguments are fixed.
  const pack = spawnSync('npm pack --dry-run --json --ignore-scripts', { cwd: ROOT, encoding: 'utf8', shell: true });
  assert.equal(pack.status, 0, pack.stderr);
  const files = new Set((JSON.parse(pack.stdout) as Array<{ files: Array<{ path: string }> }>)[0]?.files.map((f) => f.path.replace(/\\/g, '/')));
  for (const needed of [
    'bin/cbm.js',
    'dist/cli/main.js',
    'demo/script/script.json',
    'demo/repo/package.json',
    'templates/fix-failing-tests.md',
    'skills/codebymorning/SKILL.md',
    '.claude-plugin/plugin.json',
    'README.md',
    'LICENSE',
  ])
    assert.ok(files.has(needed), `${needed} is published`);
  const unwanted = [...files].filter((f) => /^(src|tests|\.build|node_modules|examples|evaluations|\.github)\//.test(f));
  assert.deepEqual(unwanted, [], 'no sources, tests or build output are published');
});

test('the plugin and marketplace manifests have the fields Claude Code requires', () => {
  const plugin = json('.claude-plugin/plugin.json');
  assert.equal(plugin.name, 'codebymorning');
  assert.ok(!String(plugin.name).startsWith('claude-'));
  const marketplace = json('.claude-plugin/marketplace.json') as { name: string; owner: { name: string }; plugins: Array<{ name: string; source: string }> };
  assert.ok(marketplace.name && marketplace.owner.name);
  assert.deepEqual(
    marketplace.plugins.map((p) => [p.name, p.source]),
    [['codebymorning', './']],
  );
});

test('the skill follows the Agent Skills specification', () => {
  for (const name of readdirSync(join(ROOT, 'skills'))) {
    const text = read(`skills/${name}/SKILL.md`);
    const fields = frontmatter(text);
    assert.equal(fields.name, name, 'the skill name matches its directory');
    assert.match(fields.name ?? '', /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok((fields.name ?? '').length <= 64);
    const description = fields.description ?? '';
    assert.ok(description.length > 0 && description.length <= 1024, `description length ${description.length}`);
    assert.ok(text.split('\n').length < 500, 'SKILL.md stays under 500 lines');
  }
});

test('relative links in the documentation point at files that exist', () => {
  const broken: string[] = [];
  for (const file of markdownFiles(ROOT)) {
    const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const match of text.matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)) {
      const target = (match[1] ?? match[2] ?? '').split('#')[0] as string;
      if (target === '' || /^[a-z]+:/i.test(target)) continue;
      if (!existsSync(resolve(dirname(file), target))) broken.push(`${file.slice(ROOT.length + 1)} -> ${target}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('every command in the documentation exists in the CLI, and the other way round', () => {
  const help = cbm(['--help']).stdout;
  const inHelp = new Set([...help.matchAll(/^ {2}([a-z]+)\b/gm)].map((m) => m[1] as string));
  for (const doc of ['docs/commands.md', 'skills/codebymorning/references/commands.md']) {
    const documented = new Set([...read(doc).matchAll(/^\| `cbm ([a-z]+)/gm)].map((m) => m[1] as string));
    assert.deepEqual([...documented].sort(), [...inHelp].sort(), doc);
  }
  for (const flag of read('docs/commands.md').matchAll(/^\| `(--[a-z-]+)/gm)) assert.ok(help.includes(flag[1] as string), `${flag[1]} is in the help text`);
});

test('the CLI reports usage errors without a stack trace', () => {
  const unknown = cbm(['frobnicate']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown command "frobnicate"/);
  assert.doesNotMatch(unknown.stderr, /\bat .*\.js:\d+/);

  const outside = cbm(['status'], tempDir('cbm-cli-'));
  assert.equal(outside.status, 1);
  assert.doesNotMatch(outside.stderr, /Unexpected error/);
});

test('audit flags a skipped test on an ordinary branch, with no session and no AI', () => {
  const repo = tempDir('cbm-audit-');
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'package.json'), '{"name":"x","scripts":{"test":"node --test"}}\n');
  writeFileSync(join(repo, 'a.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('adds', () => { assert.equal(1 + 1, 2); });\n");
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'base');
  git('checkout', '-q', '-b', 'feature');
  writeFileSync(join(repo, 'a.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest.skip('adds', () => { assert.equal(1 + 1, 2); });\n");
  git('commit', '-q', '--no-gpg-sign', '-am', 'make it green');

  const audit = cbm(['audit', '--base', 'main', '--json'], repo);
  assert.equal(audit.status, 1, audit.stderr);
  const result = JSON.parse(audit.stdout) as { blocking: number; findings: Array<{ rule: string }> };
  assert.ok(result.blocking >= 1);
  assert.ok(result.findings.some((f) => f.rule === 'test-skipped'));
});

test('workflows pin every action to a commit and ask for least privilege', () => {
  const dir = join(ROOT, '.github', 'workflows');
  for (const file of readdirSync(dir)) {
    const text = readFileSync(join(dir, file), 'utf8');
    for (const use of text.matchAll(/uses:\s*(\S+)/g)) assert.match(use[1] as string, /@[0-9a-f]{40}$/, `${file}: ${use[1]} is pinned to a commit SHA`);
    assert.match(text, /^permissions:\n {2}contents: read$/m, `${file} defaults to read-only permissions`);
  }
});

test('the guard hook denies when it cannot read its rules, and decides from them when it can', () => {
  const decision = (stdout: string) => (JSON.parse(stdout) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
  const call = { tool_name: 'Edit', tool_input: { file_path: 'src/a.js' } };

  const missing = cbm(['hook', 'guard', join(tempDir('cbm-hook-'), 'no-such-session')], ROOT, JSON.stringify(call));
  assert.equal(missing.status, 2, 'the exit code that blocks the call even if the output is not understood');
  assert.match(missing.stderr, /could not read its rules/);
  assert.equal(decision(missing.stdout).hookEventName, 'PreToolUse');
  assert.equal(decision(missing.stdout).permissionDecision, 'deny');
  assert.match(decision(missing.stdout).permissionDecisionReason, /could not read its rules/);

  const dir = tempDir('cbm-hook-');
  writeFileSync(join(dir, 'guard.json'), '{"worktree": ');
  assert.equal(decision(cbm(['hook', 'guard', dir], ROOT, JSON.stringify(call)).stdout).permissionDecision, 'deny', 'damaged rules');
  writeFileSync(join(dir, 'guard.json'), JSON.stringify({ worktree: dir }));
  assert.equal(decision(cbm(['hook', 'guard', dir], ROOT, JSON.stringify(call)).stdout).permissionDecision, 'deny', 'incomplete rules');

  writeFileSync(join(dir, 'guard.json'), JSON.stringify({ worktree: dir, protectedPaths: ['.env'], allowedPaths: [] }));
  assert.equal(decision(cbm(['hook', 'guard', dir], ROOT, 'not json').stdout).permissionDecision, 'deny', 'unreadable tool call');
  const hook = (input: unknown) => cbm(['hook', 'guard', dir], ROOT, JSON.stringify(input));
  const allowed = hook({ ...call, cwd: dir });
  assert.deepEqual([allowed.status, allowed.stdout], [0, ''], 'an edit inside the worktree is not interfered with');
  assert.match(decision(hook({ tool_name: 'Write', tool_input: { file_path: '.env' }, cwd: dir }).stdout).permissionDecisionReason, /protected/);
  assert.match(decision(hook({ tool_name: 'PowerShell', tool_input: { command: 'git push origin main' } }).stdout).permissionDecisionReason, /not allowed in an unattended session/);
  assert.equal(hook({ tool_name: 'PowerShell', tool_input: { command: 'npm test' } }).stdout, '');
});
