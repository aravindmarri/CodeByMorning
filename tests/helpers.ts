import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { mergeConfig } from '../src/core/config.js';
import { Engine, type EngineOptions } from '../src/core/engine.js';
import { snapshotRepo } from '../src/core/preflight.js';
import { SessionStore, createSession } from '../src/core/session.js';
import type { Session } from '../src/core/types.js';
import { hermeticGitEnv } from '../src/demo/demo.js';
import { type Script, ScriptedProvider } from '../src/providers/scripted.js';
import type { ImplementInput, Provider, ProviderContext } from '../src/providers/types.js';
import { run } from '../src/util/proc.js';

const IDENTITY = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };

// Every git process a test starts, directly or through the engine or the CLI, inherits this
// process's environment. Making that environment hermetic once keeps the developer's own git
// configuration (signing, hooks, templates) and any repository a parent git hook points at
// out of every test.
const hermetic = hermeticGitEnv(process.env, IDENTITY);
for (const name of Object.keys(process.env)) {
  if (!(name in hermetic)) delete process.env[name];
}
Object.assign(process.env, hermetic);

/** Scenario tests start real git and test-runner processes; a hung one must fail the test, not the whole job. */
export const SCENARIO = { timeout: 300_000 };

const tempDirs: string[] = [];

/** A new temporary directory that is removed when the test file finishes. */
export function tempDir(prefix: string): string {
  return track(mkdtempSync(join(tmpdir(), prefix)));
}

/** Remove a directory someone else created when the test file finishes. */
export function track(dir: string): string {
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Leftovers in the temp directory are untidy, not a test failure.
    }
  }
});

export async function sh(cwd: string, command: string, args: string[]): Promise<string> {
  const result = await run(command, args, { cwd });
  if (result.exitCode !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.spawnError}`);
  return result.stdout.trim();
}

export function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, 'utf8');
  }
}

export const testFile = (module: string, fn: string, call: string, expected: string) =>
  `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { ${fn} } from '../src/${module}.js';\n\ntest('${fn} works', () => {\n  assert.equal(${call}, ${expected});\n});\n`;

/** A small JavaScript project with one passing test. */
export const BASE_FILES: Record<string, string> = {
  'package.json': `${JSON.stringify({ name: 'calc', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'src/add.js': 'export const add = (a, b) => a + b;\n',
  'tests/add.test.js': testFile('add', 'add', 'add(1, 2)', '3'),
  'README.md': '# calc\n',
};

export async function makeRepo(extra: Record<string, string> = {}, dirPrefix = 'cbm-test-'): Promise<string> {
  const root = tempDir(dirPrefix);
  write(root, { ...BASE_FILES, ...extra });
  await sh(root, 'git', ['init', '-q', '-b', 'main']);
  await sh(root, 'git', ['config', 'core.autocrlf', 'false']);
  await sh(root, 'git', ['config', 'user.name', 'Test']);
  await sh(root, 'git', ['config', 'user.email', 'test@example.com']);
  await sh(root, 'git', ['add', '-A']);
  await sh(root, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'initial']);
  return root;
}

/** A repository holding only the given files: no manifest, so no project checks are detected. */
export async function makePlainRepo(files: Record<string, string>): Promise<string> {
  const root = tempDir('cbm-test-');
  write(root, files);
  await sh(root, 'git', ['init', '-q', '-b', 'main']);
  await sh(root, 'git', ['config', 'core.autocrlf', 'false']);
  await sh(root, 'git', ['config', 'user.name', 'Test']);
  await sh(root, 'git', ['config', 'user.email', 'test@example.com']);
  await sh(root, 'git', ['add', '-A']);
  await sh(root, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'initial']);
  return root;
}

export function requirement(id: string, feature: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    title: `Add ${feature}`,
    original: `add ${feature}`,
    acceptance: [`${feature}() returns the right value`],
    files: [`src/${feature}.js`, `tests/${feature}.test.js`],
    verification: [{ description: `${feature} tests`, command: `node --test tests/${feature}.test.js` }],
    ...extra,
  };
}

/** Scripted edits: a correct implementation of a one-line function plus its test. */
export const good = (feature: string, body: string, call: string, expected: string): Record<string, string> => ({
  [`src/${feature}.js`]: `export const ${feature} = ${body};\n`,
  [`tests/${feature}.test.js`]: testFile(feature, feature, call, expected),
});

export const SUB_GOOD = good('sub', '(a, b) => a - b', 'sub(3, 1)', '2');
export const SUB_BAD = good('sub', '(a, b) => a + b', 'sub(3, 1)', '2');
export const MUL_GOOD = good('mul', '(a, b) => a * b', 'mul(3, 2)', '6');

/** Wraps a provider so a test can run code at a precise moment (stop the session, corrupt state, ...). */
export class HookedProvider implements Provider {
  readonly name: string;
  readonly simulated = true;
  constructor(
    readonly inner: ScriptedProvider,
    private readonly beforeImplement: (input: ImplementInput, ctx: ProviderContext) => void | Promise<void>,
  ) {
    this.name = inner.name;
  }
  health() {
    return this.inner.health();
  }
  plan(...args: Parameters<Provider['plan']>) {
    return this.inner.plan(...args);
  }
  async implement(ctx: ProviderContext, input: ImplementInput) {
    await this.beforeImplement(input, ctx);
    return this.inner.implement(ctx, input);
  }
  review(...args: Parameters<Provider['review']>) {
    return this.inner.review(...args);
  }
}

export interface Harness {
  root: string;
  store: SessionStore;
  provider: ScriptedProvider;
  events: string[];
  run(options?: Partial<EngineOptions>): Promise<Session>;
}

export async function harness(options: {
  root?: string;
  files?: Record<string, string>;
  plan: unknown;
  script: Script;
  config?: Record<string, unknown>;
  deadline?: Date;
  dirPrefix?: string;
}): Promise<Harness> {
  const root = options.root ?? (await makeRepo(options.files, options.dirPrefix));
  const provider = new ScriptedProvider(options.script);
  const limits = { reserveMinutes: 0.01, ...((options.config?.limits as object | undefined) ?? {}) };
  const config = mergeConfig({ ...options.config, limits });
  const session = createSession({
    request: 'test request',
    mode: 'overnight',
    repo: await snapshotRepo(root),
    config,
    provider: { name: provider.name, simulated: true },
    ...(options.deadline ? { deadline: options.deadline } : {}),
  });
  const store = new SessionStore(root, session.id);
  store.save(session);
  const events: string[] = [];
  return {
    root,
    store,
    provider,
    events,
    run: (extra = {}) => new Engine({ store, provider, plan: options.plan, onEvent: (e) => events.push(`${e.type}: ${e.message}`), sleep: async () => {}, ...extra }).run(),
  };
}

export const byId = (session: Session, id: string) => {
  const req = session.requirements.find((r) => r.id === id);
  if (!req) throw new Error(`no requirement ${id}`);
  return req;
};
