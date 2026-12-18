import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeConfig } from '../core/config.js';
import { Engine } from '../core/engine.js';
import { snapshotRepo } from '../core/preflight.js';
import { SessionStore, createSession } from '../core/session.js';
import { ScriptedProvider } from '../providers/scripted.js';
import { writeReports } from '../report/write.js';
import { ensureDir, packageRoot } from '../util/fs.js';
import { run } from '../util/proc.js';
const DEMO_IDENTITY = { GIT_AUTHOR_NAME: 'Demo Developer', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'Demo Developer', GIT_COMMITTER_EMAIL: 'demo@example.com' };
async function gitIn(cwd, args) {
    const result = await run('git', args, { cwd, env: { ...process.env, ...DEMO_IDENTITY } });
    if (result.exitCode !== 0)
        throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.spawnError}`);
}
/**
 * Run a complete session on a throwaway sample project. The agent is scripted
 * (and labelled as such); the worktree, the test runs, the integrity and scope
 * checks, the checkpoints and the report are all real.
 */
export async function runDemo(options = {}) {
    const root = packageRoot();
    const scriptDir = join(root, 'demo', 'script');
    const script = JSON.parse(readFileSync(join(scriptDir, 'script.json'), 'utf8'));
    const projectDir = options.dir ?? mkdtempSync(join(tmpdir(), 'cbm-demo-'));
    ensureDir(projectDir);
    cpSync(join(root, 'demo', 'repo'), projectDir, { recursive: true });
    await gitIn(projectDir, ['init', '-q', '-b', 'main']);
    await gitIn(projectDir, ['config', 'core.autocrlf', 'false']);
    await gitIn(projectDir, ['add', '-A']);
    await gitIn(projectDir, ['commit', '-q', '-m', 'ledger-lite sample project']);
    if (!options.fast) {
        for (const steps of Object.values(script.steps))
            for (const step of steps)
                step.delayMs = 700;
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
    let report;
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
    if (!report)
        report = await writeReports(store, finished);
    return { projectDir, session: finished, report };
}
