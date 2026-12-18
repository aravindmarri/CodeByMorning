import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeConfig } from '../core/config.js';
import { Engine } from '../core/engine.js';
import { snapshotRepo } from '../core/preflight.js';
import { SessionStore, createSession } from '../core/session.js';
import type { Session, SessionEvent } from '../core/types.js';
import { type Script, ScriptedProvider } from '../providers/scripted.js';
import { type ReportFiles, writeReports } from '../report/write.js';
import { ensureDir, packageRoot } from '../util/fs.js';
import { run } from '../util/proc.js';

export interface DemoOptions {
  /** Where to create the sample project. Defaults to a new temporary directory. */
  dir?: string;
  /** Skip the pauses that make the demo readable. */
  fast?: boolean;
  onEvent?: (event: SessionEvent) => void;
}

export interface DemoResult {
  projectDir: string;
  session: Session;
  report: ReportFiles;
}

const DEMO_IDENTITY = { GIT_AUTHOR_NAME: 'Demo Developer', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'Demo Developer', GIT_COMMITTER_EMAIL: 'demo@example.com' };

/**
 * An environment in which git behaves the same on every machine: no user or system configuration
 * (so no signing, hooks path or templates), no repository inherited from a parent git process
 * (GIT_DIR and friends are set while a hook runs), and a fixed identity.
 */
export function hermeticGitEnv(base: NodeJS.ProcessEnv = process.env, identity: Record<string, string> = DEMO_IDENTITY): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && !/^GIT_/i.test(name)) env[name] = value;
  }
  // Git for Windows cannot open the device path that os.devNull gives (\\.\nul); it accepts NUL.
  const empty = process.platform === 'win32' ? 'NUL' : '/dev/null';
  return { ...env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...identity };
}

async function gitIn(cwd: string, args: string[]): Promise<void> {
  const result = await run('git', args, { cwd, env: hermeticGitEnv() });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.spawnError}`);
}

/**
 * Run a complete session on a throwaway sample project. The agent is scripted
 * (and labelled as such); the worktree, the test runs, the integrity and scope
 * checks, the checkpoints and the report are all real.
 */
export async function runDemo(options: DemoOptions = {}): Promise<DemoResult> {
  const root = packageRoot();
  const scriptDir = join(root, 'demo', 'script');
  const script = JSON.parse(readFileSync(join(scriptDir, 'script.json'), 'utf8')) as Script & { request: string };

  const projectDir = options.dir ?? mkdtempSync(join(tmpdir(), 'cbm-demo-'));
  ensureDir(projectDir);
  cpSync(join(root, 'demo', 'repo'), projectDir, { recursive: true });
  await gitIn(projectDir, ['init', '-q', '-b', 'main']);
  await gitIn(projectDir, ['config', 'core.autocrlf', 'false']);
  await gitIn(projectDir, ['add', '-A']);
  await gitIn(projectDir, ['commit', '-q', '--no-gpg-sign', '--no-verify', '-m', 'ledger-lite sample project']);

  if (!options.fast) {
    for (const steps of Object.values(script.steps)) for (const step of steps) step.delayMs = 700;
  }
  const provider = new ScriptedProvider(script, scriptDir);
  const config = mergeConfig({ protectedPaths: ['config/production.json'], limits: { reserveMinutes: 0.01, maxDurationMinutes: 30 } });
  const session = createSession({
    request: script.request,
    mode: 'demo',
    repo: await snapshotRepo(projectDir),
    config,
    provider: { name: provider.name, simulated: true },
  });
  const store = new SessionStore(projectDir, session.id);
  store.save(session);

  let report: ReportFiles | undefined;
  const engine = new Engine({
    store,
    provider,
    plan: script.plan,
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    onFinish: async (finished) => {
      report = await writeReports(store, finished);
    },
  });
  const finished = await engine.run();
  if (!report) report = await writeReports(store, finished);
  return { projectDir, session: finished, report };
}
