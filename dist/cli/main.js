import { spawn } from 'node:child_process';
import { existsSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { auditBranch } from '../core/audit.js';
import { ConfigError, configPath, loadConfig, setConfigValue } from '../core/config.js';
import { Engine, activeMs } from '../core/engine.js';
import * as git from '../core/git.js';
import { isBlocking } from '../core/integrity.js';
import { PlanError, setStatus, summarize } from '../core/ledger.js';
import { checkReadiness, snapshotRepo, startCheck } from '../core/preflight.js';
import { SessionError, SessionStore, createSession, listSessionIds, openSession } from '../core/session.js';
import { runDemo } from '../demo/demo.js';
import { ClaudeCodeProvider } from '../providers/claude-code.js';
import { ScriptedProvider } from '../providers/scripted.js';
import { renderMarkdown, renderPullRequest } from '../report/markdown.js';
import { STATUS_LABEL, statusTone } from '../report/model.js';
import { writeShareReport } from '../report/share.js';
import { renderTerminal } from '../report/terminal.js';
import { writeReports } from '../report/write.js';
import { UserError } from '../util/errors.js';
import { packageRoot, packageVersion } from '../util/fs.js';
import { run } from '../util/proc.js';
import { Painter, detectStyle, pad } from '../util/term.js';
import { formatClock, formatDuration, parseDuration, parseUntil } from '../util/time.js';
import { UsageError, assertKnownFlags, list, parseArgs, str } from './args.js';
import { runGuardHook } from './hook.js';
const p = new Painter(detectStyle());
const out = (text = '') => process.stdout.write(`${text}\n`);
const HELP = `CodeByMorning ${packageVersion()}
Go to sleep with an idea. Wake up to working code.

Usage: cbm <command> [options]

Try it
  demo                         Run a complete session on a sample project (no AI needed)
  doctor                       Check that this project is ready for an unattended session

Run
  plan "<request>"             Turn a request into a requirement ledger; changes nothing
  start "<request>"            Plan, implement, verify and report in an isolated worktree
      --until 07:00            Stop starting new work at this time
      --for 6h                 Or after this much working time
      --focus                  Treat the request as one requirement (no planning step)
      --check "<command>"      Acceptance command for --focus (repeatable)
      --plan <file>            Use a plan file instead of asking the assistant
      --session <id>           Start a session created by "cbm plan"
      --template <name>        Wrap the request in a saved template
      --allow <path>           Only these paths may change (repeatable)
      --protect <path>         Never change these paths (repeatable)
      --max-attempts <n>       Attempts per requirement (default 3)
      --no-review              Skip the independent review
      --detach                 Run in the background and return immediately
  status [id]                  Show progress of the latest (or given) session
  stop [id]                    Stop gracefully; progress is kept
  resume [id]                  Continue an interrupted, paused or stopped session

Review
  report [id]                  Show the morning report (--format md|html|json|pr, --open)
      --share                  Write report.share.json for bug reports: no request, code or paths
  review [id] [R#]             Inspect requirements, evidence and diffs (--diff)
  fix <R#> "<hint>"            Retry one requirement with your guidance
  pr [id]                      Print a pull request description (--create opens a draft PR)
  keep [id]                    Remove the worktree, keep the branch
  discard [id] --yes           Remove the worktree and the branch
  history                      List past sessions

Anywhere
  audit [--base <branch>]      Check any branch for weakened tests and scope creep (no AI)
  config [get|set <key> <v>]   Show or change project settings
  templates                    List request templates

Docs: https://github.com/aravindmarri/CodeByMorning`;
// ------------------------------------------------------------------ output
function icon(type) {
    switch (type) {
        case 'verified':
        case 'accepted':
        case 'finished':
            return p.ok(p.sym.ok);
        case 'rejected':
        case 'failed':
        case 'error':
            return p.bad(p.sym.bad);
        case 'blocked':
        case 'paused':
        case 'scope':
        case 'usage_limit':
        case 'review_rejected':
        case 'deferred':
        case 'recovery':
            return p.warn(p.sym.warn);
        default:
            return p.info(p.sym.dot);
    }
}
function printEvent(event) {
    const time = new Date(event.at).toTimeString().slice(0, 8);
    out(`  ${p.dim(time)} ${icon(event.type)} ${event.message}`);
}
function levelMark(level) {
    return level === 'ok' ? p.ok(p.sym.ok) : level === 'warn' ? p.warn(p.sym.warn) : level === 'fail' ? p.bad(p.sym.bad) : p.dim(p.sym.dot);
}
function banner(title) {
    out('');
    out(`  ${p.paint('CodeByMorning', 'bold')} ${p.dim(title)}`);
    out(`  ${p.rule(56)}`);
}
// ----------------------------------------------------------------- helpers
async function repoRootOrThrow() {
    const root = await git.mainRepoRoot(process.cwd());
    if (!root)
        throw new UsageError('This directory is not inside a Git repository. Run this from your project, or try "cbm demo".');
    return root;
}
/** Read and check a simulated-agent script. `needsPlan` is set when the script is the only source of a plan. */
function loadScript(scriptFile, needsPlan) {
    const file = resolve(scriptFile);
    let raw;
    try {
        raw = JSON.parse(readFileSync(file, 'utf8'));
    }
    catch (err) {
        throw new UsageError(`Could not read the script file ${scriptFile}: ${err.message}`);
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        throw new UsageError(`The script file ${scriptFile} must contain a JSON object.`);
    const script = raw;
    if (script.steps !== undefined && (typeof script.steps !== 'object' || script.steps === null || Array.isArray(script.steps))) {
        throw new UsageError(`In the script file ${scriptFile}, "steps" must be an object keyed by requirement id.`);
    }
    const hasPlan = script.plan !== undefined || script.planFail !== undefined;
    if (!hasPlan && script.steps === undefined)
        throw new UsageError(`The script file ${scriptFile} has neither a "plan" nor "steps", so there is nothing to run.`);
    if (needsPlan && !hasPlan)
        throw new UsageError(`The script file ${scriptFile} has no "plan". Add one, or pass --plan <file> or --focus.`);
    return new ScriptedProvider({ ...script, steps: script.steps ?? {} }, dirname(file));
}
function makeProvider(flags, name, needsPlan = false) {
    const scriptFile = str(flags, 'script') ?? process.env.CBM_SCRIPT;
    if (scriptFile)
        return loadScript(scriptFile, needsPlan);
    if (name === 'claude-code')
        return new ClaudeCodeProvider();
    if (name === 'scripted')
        throw new UsageError('This session used a simulated agent (the demo or a script), so it cannot be continued with a real assistant. Try it on your own project: cbm start "what you want done"');
    throw new UsageError(`Unknown provider "${name}". This release supports: claude-code.`);
}
function count(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
}
/** True when the session had a branch and it no longer exists (discarded, or deleted by hand). */
async function branchGone(root, session) {
    return session.workspace !== undefined && !(await git.branchExists(root, session.workspace.branch));
}
async function requireBranch(root, session) {
    if (await branchGone(root, session)) {
        throw new UsageError(`Branch ${session.workspace?.branch} was discarded, so session ${session.id} cannot be continued. Start a new one with: cbm start "what you want done"`);
    }
}
/** One word for where a session stands, used by both status and history, with a tone that reflects the ledger. */
function sessionState(session, running) {
    if (running)
        return { word: 'running', tone: 'info' };
    if (session.status === 'running')
        return { word: 'interrupted', tone: 'warn' };
    if (session.status === 'planned')
        return { word: 'planned', tone: 'info' };
    if (session.status !== 'completed')
        return { word: session.status, tone: 'warn' };
    const ledger = summarize(session.requirements);
    if (ledger.total > 0 && ledger.verified === ledger.total)
        return { word: 'finished', tone: 'ok' };
    return { word: 'finished', tone: ledger.total > 0 && ledger.verified + ledger.partiallyVerified === 0 ? 'bad' : 'warn' };
}
function toneMark(tone) {
    return tone === 'ok' ? p.ok(p.sym.ok) : tone === 'bad' ? p.bad(p.sym.bad) : tone === 'warn' ? p.warn(p.sym.warn) : p.info(p.sym.dot);
}
function tonePaint(tone, text) {
    return tone === 'ok' ? p.ok(text) : tone === 'bad' ? p.bad(text) : tone === 'warn' ? p.warn(text) : p.info(text);
}
async function greetingName(root) {
    const name = (await git.git(root, ['config', 'user.name'], { allowFail: true })).stdout.trim();
    return name.split(/\s+/)[0] || undefined;
}
function templateDirs(root) {
    return [...(root ? [join(root, '.codebymorning', 'templates')] : []), join(packageRoot(), 'templates')];
}
function applyTemplate(name, request, root) {
    for (const dir of templateDirs(root)) {
        const file = join(dir, `${name}.md`);
        if (existsSync(file)) {
            const body = readFileSync(file, 'utf8').replace(/^<!--[\s\S]*?-->\s*/, '');
            return body.includes('{{request}}') ? body.replace(/\{\{request\}\}/g, request).trim() : `${body.trim()}\n\n${request}`.trim();
        }
    }
    throw new UsageError(`No template named "${name}". Run "cbm templates" to list them.`);
}
function applyOverrides(config, flags) {
    const allow = list(flags, 'allow');
    if (allow.length > 0)
        config.allowedPaths = allow;
    config.protectedPaths = [...new Set([...config.protectedPaths, ...list(flags, 'protect')])];
    const attempts = str(flags, 'max-attempts');
    if (attempts !== undefined) {
        const n = Number(attempts);
        if (!Number.isInteger(n) || n < 1 || n > 10)
            throw new UsageError('--max-attempts must be a whole number from 1 to 10.');
        config.limits.maxAttemptsPerRequirement = n;
    }
    if (flags['no-review'])
        config.review.enabled = false;
    const model = str(flags, 'model');
    if (model)
        config.provider.model = model;
    const duration = str(flags, 'for');
    if (duration)
        config.limits.maxDurationMinutes = Math.max(1, Math.round(parseDuration(duration) / 60_000));
}
/** Run the engine in this process, printing progress, then the report. Returns the exit code. */
async function runForeground(store, provider, options = {}) {
    const engine = new Engine({
        store,
        provider,
        ...(options.plan !== undefined ? { plan: options.plan } : {}),
        ...(options.planOnly ? { planOnly: true } : {}),
        onEvent: options.quiet ? () => { } : printEvent,
        onFinish: async (session) => {
            await writeReports(store, session);
        },
    });
    const onSignal = () => {
        store.requestStop();
        out(`\n  ${p.warn(p.sym.warn)} Stopping after the current step. Progress is saved.`);
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    const session = await engine.run();
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    if (options.planOnly) {
        printPlan(session);
        return session.status === 'planned' ? 0 : 2;
    }
    const report = await writeReports(store, session);
    out(renderTerminal(report.model, p));
    out(`  ${p.dim('Open the full report:')} cbm report --open`);
    out('');
    return session.status === 'completed' ? 0 : 2;
}
function runDetached(store, flags) {
    const log = join(store.dir, 'engine.log');
    const fd = openSync(log, 'a');
    const args = [join(packageRoot(), 'bin', 'cbm.js'), 'run', store.id];
    const script = str(flags, 'script');
    if (script)
        args.push('--script', resolve(script));
    const child = spawn(process.execPath, args, { cwd: store.repoRoot, detached: true, stdio: ['ignore', fd, fd], windowsHide: true, env: { ...process.env, CBM_NO_COLOR: '1' } });
    child.unref();
    out('');
    out(`  ${p.ok(p.sym.ok)} Session ${store.id} is running in the background (process ${child.pid}).`);
    out(`    ${p.dim('Progress')}  cbm status`);
    out(`    ${p.dim('Stop')}      cbm stop`);
    out(`    ${p.dim('Log')}       ${log}`);
    out(`  ${p.dim('It runs only while this computer stays on, awake and online.')}`);
    out('');
    return 0;
}
function printPlan(session) {
    banner('plan');
    out(`  ${p.dim('Request')}  ${session.request.replace(/\s+/g, ' ').slice(0, 200)}`);
    out('');
    for (const r of session.requirements) {
        out(`  ${p.bold(r.id)} ${r.title} ${p.dim(`[${r.priority}${r.dependsOn.length ? `, after ${r.dependsOn.join(', ')}` : ''}]`)}`);
        for (const a of r.acceptance)
            out(`      ${p.dim(p.sym.dot)} ${a}`);
        for (const v of r.verification)
            out(`      ${v.kind === 'command' ? p.ok('check') : p.warn('human')} ${v.kind === 'command' ? v.command : v.description}`);
        if (r.verification.length === 0)
            out(`      ${p.warn('no automated check')} ${p.dim('only the project checks will be used')}`);
    }
    if (session.planNotes.length > 0) {
        out('');
        out(`  ${p.bold('Before you leave')}`);
        for (const note of session.planNotes)
            out(`  ${p.warn(p.sym.warn)} ${note}`);
    }
    out('');
    if (session.status === 'planned') {
        out('  Nothing in your project was modified. Start this plan with:');
        out(`    cbm start --session ${session.id} --until 07:00`);
    }
    else {
        out(`  ${p.warn(p.sym.warn)} ${session.pauseDetail ?? 'Planning did not finish.'}`);
    }
    out('');
}
// ---------------------------------------------------------------- commands
async function cmdDemo(args) {
    banner('demo');
    out(`  A real session on a throwaway sample project. ${p.warn('The agent is simulated')} (scripted`);
    out('  edits); the worktree, test runs, integrity checks and report are real.');
    out('');
    const dir = str(args.flags, 'dir');
    const result = await runDemo({ ...(dir ? { dir: resolve(dir) } : {}), fast: Boolean(args.flags.fast), onEvent: printEvent });
    out(renderTerminal(result.report.model, p));
    out(`  ${p.bold('What you just saw')}`);
    out(`  ${p.dim(p.sym.dot)} R1 claimed "complete" after skipping a test. The integrity check rejected it.`);
    out(`  ${p.dim(p.sym.dot)} R2 claimed "complete" with failing tests. The engine ran them and rejected it.`);
    out(`  ${p.dim(p.sym.dot)} R3 passed its tests, but the reviewer found a missed criterion. It was corrected.`);
    out(`  ${p.dim(p.sym.dot)} R4 needed credentials, so it is reported as blocked instead of faked.`);
    out(`  ${p.dim(p.sym.dot)} One test was already failing before the session and is not blamed on it.`);
    out('');
    out(`  ${p.dim('HTML report')}     ${result.report.html}`);
    out(`  ${p.dim('Sample project')}  ${result.projectDir}`);
    out('');
    out(`  ${p.bold('Next')}  cd into your own repository and run: cbm doctor`);
    out('');
    if (args.flags.open)
        openFile(result.report.html);
    return 0;
}
async function cmdDoctor(args) {
    const readiness = await checkReadiness(process.cwd(), new ClaudeCodeProvider());
    if (args.flags.json) {
        out(JSON.stringify({ ready: readiness.ready, items: readiness.items }, null, 2));
        return readiness.ready ? 0 : 1;
    }
    banner('readiness');
    for (const item of readiness.items) {
        out(`  ${levelMark(item.level)} ${pad(item.label, 24)}${item.detail}`);
        if (item.fix)
            out(`    ${' '.repeat(24)}${p.dim(item.fix)}`);
    }
    out('');
    const warnings = readiness.items.filter((i) => i.level === 'warn').length;
    if (!readiness.ready)
        out(`  ${p.bad('Not ready.')} Fix the items marked ${p.sym.bad} above.`);
    else
        out(`  ${p.ok('Ready.')}${warnings ? ` ${warnings} thing${warnings === 1 ? '' : 's'} to be aware of.` : ''} Start with: cbm start "what you want done" --until 07:00`);
    out('');
    return readiness.ready ? 0 : 1;
}
/** Refuse to start when the assistant is missing or signed out; print anything else worth knowing. */
async function checkProvider(provider, plannedMinutes) {
    const check = startCheck(await provider.health({ plannedMinutes }));
    if (check.refusal)
        throw new UsageError(check.refusal);
    for (const warning of check.warnings)
        out(`  ${p.warn(p.sym.warn)} ${warning}`);
}
async function prepareSession(args, mode) {
    const root = await repoRootOrThrow();
    const config = loadConfig(root);
    applyOverrides(config, args.flags);
    if (!config.report.greetingName) {
        const name = await greetingName(root);
        if (name)
            config.report.greetingName = name;
    }
    let request = args.positional.join(' ').trim();
    const template = str(args.flags, 'template');
    if (template)
        request = applyTemplate(template, request, root);
    if (!request)
        throw new UsageError(`Say what you want done, for example: cbm ${mode === 'plan' ? 'plan' : 'start'} "Fix the failing checkout tests"`);
    const until = str(args.flags, 'until');
    const deadline = until ? parseUntil(until) : undefined;
    const planFile = str(args.flags, 'plan');
    const provider = makeProvider(args.flags, str(args.flags, 'provider') ?? config.provider.name, !planFile && !args.flags.focus);
    await checkProvider(provider, config.limits.maxDurationMinutes);
    let plan;
    if (planFile) {
        try {
            plan = JSON.parse(readFileSync(resolve(planFile), 'utf8'));
        }
        catch (err) {
            throw new UsageError(`Could not read the plan file ${planFile}: ${err.message}`);
        }
    }
    else if (args.flags.focus) {
        const checks = list(args.flags, 'check');
        plan = {
            requirements: [
                { id: 'R1', title: request.replace(/\s+/g, ' ').slice(0, 100), original: request, acceptance: [request], verification: checks.map((command) => ({ description: command, command })) },
            ],
        };
    }
    const session = createSession({
        request,
        mode: args.flags.focus ? 'focus' : mode,
        repo: await snapshotRepo(root),
        config,
        provider: { name: provider.name, simulated: provider.simulated, ...(config.provider.model ? { model: config.provider.model } : {}) },
        ...(deadline ? { deadline } : {}),
    });
    const store = new SessionStore(root, session.id);
    store.save(session);
    return { store, provider, ...(plan !== undefined ? { plan } : {}) };
}
function announce(session) {
    banner(session.mode === 'plan' ? 'planning' : 'session');
    out(`  ${p.dim('Session')}   ${session.id}`);
    out(`  ${p.dim('Base')}      ${session.repo.baseBranch} at ${session.repo.baseCommit.slice(0, 8)}`);
    if (session.repo.dirtyFiles.length > 0) {
        out(`  ${p.warn(p.sym.warn)} ${session.repo.dirtyFiles.length} uncommitted file${session.repo.dirtyFiles.length === 1 ? '' : 's'} in your checkout will be left untouched and are not part of this session.`);
    }
    const limits = session.config.limits;
    out(`  ${p.dim('Budget')}    ${session.deadline ? `until ${formatClock(session.deadline)}, ` : ''}at most ${formatDuration(limits.maxDurationMinutes * 60_000)} of work, ${limits.maxAttemptsPerRequirement} attempts per requirement`);
    out('');
}
async function cmdStart(args) {
    const existing = str(args.flags, 'session');
    if (existing) {
        const root = await repoRootOrThrow();
        const store = openSession(root, existing);
        const { session } = store.load();
        if (session.status !== 'planned')
            throw new UsageError(`Session ${store.id} is ${session.status}. Use "cbm resume ${store.id}" instead.`);
        applyOverrides(session.config, args.flags);
        const until = str(args.flags, 'until');
        if (until)
            session.deadline = parseUntil(until).toISOString();
        const provider = makeProvider(args.flags, session.provider.name);
        await checkProvider(provider, session.config.limits.maxDurationMinutes);
        session.mode = 'overnight';
        store.save(session);
        announce(session);
        if (args.flags.detach)
            return runDetached(store, args.flags);
        return runForeground(store, provider);
    }
    if (args.flags.detach && (args.flags.focus || str(args.flags, 'plan'))) {
        throw new UsageError('--detach cannot be combined with --plan or --focus. Run "cbm plan" first, then "cbm start --session <id> --detach".');
    }
    const { store, provider, plan } = await prepareSession(args, 'overnight');
    announce(store.load().session);
    if (args.flags.detach)
        return runDetached(store, args.flags);
    return runForeground(store, provider, plan !== undefined ? { plan } : {});
}
async function cmdPlan(args) {
    const { store, provider, plan } = await prepareSession(args, 'plan');
    announce(store.load().session);
    return runForeground(store, provider, { planOnly: true, ...(plan !== undefined ? { plan } : {}) });
}
async function cmdRun(args) {
    const root = await repoRootOrThrow();
    const store = openSession(root, args.positional[0]);
    const { session } = store.load();
    return runForeground(store, makeProvider(args.flags, session.provider.name));
}
async function cmdResume(args) {
    const root = await repoRootOrThrow();
    const store = openSession(root, args.positional[0]);
    const { session } = store.load();
    if (store.isRunning())
        throw new UsageError(`Session ${store.id} is already running. Watch it with "cbm status".`);
    await requireBranch(root, session);
    const until = str(args.flags, 'until');
    const extra = str(args.flags, 'for');
    const deadline = until ? parseUntil(until) : undefined;
    const extraMs = extra ? parseDuration(extra) : undefined;
    let reopened = [];
    if (session.status === 'completed') {
        const unfinished = session.requirements.filter((r) => r.status !== 'verified' && r.status !== 'partially_verified' && r.status !== 'failed');
        if (unfinished.length === 0) {
            const failed = session.requirements.some((r) => r.status === 'failed');
            out(`\n  Session ${store.id} already finished${failed ? '' : ' and has nothing left to do'}. To retry one requirement: cbm fix <R#> "what to do differently"\n`);
            return 0;
        }
        for (const req of unfinished) {
            if (req.status === 'blocked' || req.status === 'deferred') {
                req.attempts = 0;
                delete req.blocker;
                setStatus(req, 'pending', 'Reopened by "cbm resume".');
            }
        }
        reopened = unfinished.map((r) => r.id);
        session.status = 'paused';
        delete session.finishedAt;
    }
    if (deadline)
        session.deadline = deadline.toISOString();
    else if (session.deadline && Date.parse(session.deadline) <= Date.now())
        delete session.deadline;
    const used = activeMs(session);
    if (extraMs !== undefined) {
        session.config.limits.maxDurationMinutes = Math.ceil((used + extraMs) / 60_000) + session.config.limits.reserveMinutes;
    }
    else if (session.config.limits.maxDurationMinutes * 60_000 - used <= (session.config.limits.reserveMinutes + 1) * 60_000) {
        throw new UsageError(`This session has used its time budget (${formatDuration(used)}). Give it more, for example: cbm resume --for 2h`);
    }
    if (session.mode === 'plan')
        session.mode = 'overnight';
    const provider = makeProvider(args.flags, session.provider.name);
    store.save(session);
    if (reopened.length > 0)
        store.event('reopened', `Reopened by "cbm resume": ${reopened.join(', ')}.`);
    announce(session);
    if (args.flags.detach)
        return runDetached(store, args.flags);
    return runForeground(store, provider);
}
async function cmdStatus(args) {
    const root = await repoRootOrThrow();
    const store = openSession(root, args.positional[0]);
    const { session } = store.load();
    const running = store.isRunning();
    const ledger = summarize(session.requirements);
    const gone = await branchGone(root, session);
    const state = sessionState(session, running);
    if (args.flags.json) {
        out(JSON.stringify({
            id: session.id,
            status: session.status,
            state: state.word,
            branchDeleted: gone,
            running,
            pauseReason: session.pauseReason,
            ledger,
            branch: session.workspace?.branch,
            activeMs: activeMs(session),
            requirements: session.requirements.map((r) => ({ id: r.id, title: r.title, status: r.status, attempts: r.attempts })),
        }, null, 2));
        return 0;
    }
    banner('status');
    out(`  ${p.dim('Session')}   ${session.id}  ${tonePaint(state.tone, state.word === 'interrupted' ? 'interrupted (not running; use "cbm resume")' : state.word)}`);
    if (session.workspace) {
        const note = gone ? 'deleted by "cbm discard"' : existsSync(session.workspace.path) ? '' : 'worktree removed; the branch is kept';
        out(`  ${p.dim('Branch')}    ${session.workspace.branch}${note ? `  ${p.warn(`(${note})`)}` : ''}`);
    }
    out(`  ${p.dim('Worked')}    ${formatDuration(activeMs(session))}${session.deadline ? `   ${p.dim('until')} ${formatClock(session.deadline)}` : ''}`);
    out(`  ${p.dim('Ledger')}    ${ledger.verified}/${ledger.total} verified${ledger.partiallyVerified ? `, ${ledger.partiallyVerified} partial` : ''}${ledger.blocked ? `, ${ledger.blocked} blocked` : ''}${ledger.failed ? `, ${ledger.failed} failed` : ''}${ledger.pending ? `, ${ledger.pending} to do` : ''}`);
    if (session.pauseDetail && !running)
        out(`  ${p.warn(p.sym.warn)} ${session.pauseDetail}`);
    out('');
    for (const r of session.requirements) {
        const tone = statusTone(r.status);
        const mark = tone === 'ok' ? p.ok(p.sym.ok) : tone === 'bad' ? p.bad(p.sym.bad) : tone === 'warn' ? p.warn(p.sym.warn) : p.dim(p.sym.pending);
        out(`  ${mark} ${pad(r.id, 4)}${pad(r.title.slice(0, 52), 54)}${p.dim(STATUS_LABEL[r.status].toLowerCase())}`);
    }
    const events = store.events().slice(-6);
    if (events.length > 0) {
        out('');
        out(`  ${p.bold('Latest')}`);
        events.forEach(printEvent);
    }
    out('');
    return 0;
}
async function cmdStop(args) {
    const root = await repoRootOrThrow();
    const store = openSession(root, args.positional[0]);
    if (!store.isRunning()) {
        out(`\n  Session ${store.id} is not running.\n`);
        return 0;
    }
    store.requestStop();
    out(`\n  ${p.ok(p.sym.ok)} Stop requested for ${store.id}. It will save its progress and stop within a few seconds.`);
    out('    Continue later with: cbm resume\n');
    return 0;
}
function openFile(file) {
    const [command, cmdArgs] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', file]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
    try {
        spawn(command, cmdArgs, { detached: true, stdio: 'ignore', windowsHide: true })
            .on('error', () => out(`  Could not open a browser. Open this file yourself: ${file}`))
            .unref();
    }
    catch {
        out(`  Open this file in your browser: ${file}`);
    }
}
async function cmdReport(args) {
    const root = await repoRootOrThrow();
    const store = openSession(root, args.positional[0]);
    const { session } = store.load();
    if (args.flags.share && (args.flags.format !== undefined || args.flags.json || args.flags.open)) {
        throw new UsageError('--share writes its own file; use it without --format, --json or --open.');
    }
    const report = await writeReports(store, session);
    if (args.flags.share) {
        const file = writeShareReport(store.reportDir, report.model);
        out(`  Wrote a shareable summary with no request text, file names, commands, logs or paths: ${file}`);
        out('  Read it before attaching it to an issue. See docs/sharing-reports.md.');
        return 0;
    }
    const format = str(args.flags, 'format') ?? (args.flags.json ? 'json' : 'terminal');
    if (format === 'json')
        out(readFileSync(report.json, 'utf8'));
    else if (format === 'md' || format === 'markdown')
        out(renderMarkdown(report.model));
    else if (format === 'pr')
        out(renderPullRequest(report.model));
    else if (format === 'html')
        out(report.html);
    else if (format === 'terminal') {
        out(renderTerminal(report.model, p));
        out(`  ${p.dim('HTML')}      ${report.html}`);
        out(`  ${p.dim('Markdown')}  ${report.markdown}`);
        out(`  ${p.dim('JSON')}      ${report.json}`);
        out('');
    }
    else
        throw new UsageError('--format must be terminal, md, html, json or pr.');
    if (args.flags.open)
        openFile(report.html);
    return 0;
}
async function cmdReview(args) {
    const root = await repoRootOrThrow();
    const reqArg = args.positional.find((a) => /^R\d+$/i.test(a));
    const store = openSession(root, args.positional.find((a) => a !== reqArg));
    const { session } = store.load();
    banner('review');
    if (!reqArg) {
        out(`  ${p.dim('Session')}  ${session.id}   ${p.dim('Branch')}  ${session.workspace?.branch ?? 'none'}`);
        out('');
        for (const r of session.requirements) {
            const tone = statusTone(r.status);
            const mark = tone === 'ok' ? p.ok(p.sym.ok) : tone === 'bad' ? p.bad(p.sym.bad) : tone === 'warn' ? p.warn(p.sym.warn) : p.dim(p.sym.pending);
            const passed = r.evidence.filter((e) => e.passed).length;
            out(`  ${mark} ${pad(r.id, 4)}${r.title}`);
            const evidence = r.evidence.length === 0 ? 'no evidence recorded' : `${passed}/${r.evidence.length} evidence items passing`;
            out(`       ${p.dim(`${STATUS_LABEL[r.status]}. ${count(r.attempts, 'attempt')}, ${evidence}, ${count(r.changedFiles.length, 'file')}.`)}`);
        }
        const open = session.findings.filter((f) => f.resolution === 'open' && f.severity !== 'info');
        if (open.length > 0) {
            out('');
            out(`  ${p.bold('Open findings')}`);
            for (const f of open)
                out(`  ${isBlocking(f) ? p.bad(p.sym.bad) : p.warn(p.sym.warn)} ${p.dim(`[${f.severity}] ${f.rule}`)} ${f.message}`);
        }
        out('');
        out(`  ${p.dim('One requirement')}   cbm review R1 --diff`);
        out(`  ${p.dim('Retry with a hint')} cbm fix R1 "what to do differently"`);
        if (await branchGone(root, session)) {
            out(`  ${p.warn(p.sym.warn)} Branch ${session.workspace?.branch} was discarded. The report and evidence are kept.`);
        }
        else if (session.workspace) {
            out(`  ${p.dim('Whole change')}      git diff ${session.repo.baseBranch}...${session.workspace.branch}`);
            out(`  ${p.dim('When satisfied')}    cbm pr     ${p.dim('or')}  cbm discard --yes`);
        }
        out('');
        return 0;
    }
    const req = session.requirements.find((r) => r.id.toLowerCase() === reqArg.toLowerCase());
    if (!req)
        throw new UsageError(`No requirement ${reqArg} in session ${session.id}.`);
    out(`  ${p.bold(`${req.id} ${req.title}`)}  ${p.dim(`[${STATUS_LABEL[req.status].toLowerCase()}]`)}`);
    out(`  ${p.dim(req.history[req.history.length - 1]?.reason ?? '')}`);
    out('');
    out(`  ${p.dim('From the request')}  "${req.original}"`);
    if (req.acceptance.length)
        out(`  ${p.bold('Acceptance')}`);
    for (const a of req.acceptance)
        out(`    ${p.dim(p.sym.dot)} ${a}`);
    if (req.claim)
        out(`  ${p.bold("Agent's claim")}  ${req.claim}. ${p.dim((req.claimSummary ?? '').replace(/\s+/g, ' ').slice(0, 240))}`);
    if (req.evidence.length)
        out(`  ${p.bold('Evidence')}`);
    for (const e of req.evidence) {
        out(`    ${e.passed ? p.ok(p.sym.ok) : p.bad(p.sym.bad)} ${e.command ? `${e.command}  ` : ''}${p.dim(e.summary)}`);
        if (e.logFile && !e.passed)
            out(`        ${p.dim(join(store.dir, e.logFile))}`);
    }
    const findings = session.findings.filter((f) => f.requirementId === req.id);
    if (findings.length)
        out(`  ${p.bold('Findings')}`);
    for (const f of findings)
        out(`    ${p.dim(`[${f.severity}, ${f.resolution}]`)} ${f.message}`);
    if (req.changedFiles.length)
        out(`  ${p.bold('Files')}  ${req.changedFiles.join(', ')}`);
    if (args.flags.diff && session.workspace) {
        const cwd = existsSync(session.workspace.path) ? session.workspace.path : root;
        for (const commit of req.commits) {
            out('');
            out((await git.fullDiff(cwd, `${commit}^`, commit)).trimEnd());
        }
    }
    else if (req.commits.length) {
        out(`  ${p.dim('Show the change')}  cbm review ${req.id} --diff`);
    }
    out('');
    return 0;
}
async function cmdFix(args) {
    const root = await repoRootOrThrow();
    const [reqArg, ...hintParts] = args.positional;
    const hint = hintParts.join(' ').trim();
    if (!reqArg || !/^R\d+$/i.test(reqArg) || !hint)
        throw new UsageError('Usage: cbm fix <R#> "what to do differently"');
    const store = openSession(root, str(args.flags, 'session'));
    if (store.isRunning())
        throw new UsageError(`Session ${store.id} is running. Stop it first with "cbm stop".`);
    const { session } = store.load();
    const req = session.requirements.find((r) => r.id.toLowerCase() === reqArg.toLowerCase());
    if (!req)
        throw new UsageError(`No requirement ${reqArg} in session ${session.id}.`);
    await requireBranch(root, session);
    const extra = str(args.flags, 'for');
    const extraMs = extra ? parseDuration(extra) : 60 * 60_000;
    const provider = makeProvider(args.flags, session.provider.name);
    req.acceptance.push(`Developer guidance: ${hint}`);
    req.attempts = 0;
    delete req.blocker;
    setStatus(req, 'pending', `Reopened by the developer: ${hint}`);
    for (const other of session.requirements) {
        if (other.status === 'deferred')
            setStatus(other, 'pending', `${req.id} was reopened.`);
    }
    session.status = 'paused';
    delete session.finishedAt;
    const used = activeMs(session);
    session.config.limits.maxDurationMinutes = Math.ceil((used + extraMs) / 60_000) + session.config.limits.reserveMinutes;
    if (session.deadline && Date.parse(session.deadline) <= Date.now())
        delete session.deadline;
    store.save(session);
    store.event('fix', `${req.id} reopened with guidance: ${hint}`, { requirementId: req.id });
    announce(session);
    return runForeground(store, provider);
}
async function cmdPr(args) {
    const root = await repoRootOrThrow();
    const store = openSession(root, args.positional[0]);
    const { session } = store.load();
    if (await branchGone(root, session)) {
        throw new UsageError(`Branch ${session.workspace?.branch} was discarded, so there is nothing to open a pull request from. The report is still available: cbm report`);
    }
    const report = await writeReports(store, session);
    if (!args.flags.create) {
        out(renderPullRequest(report.model));
        process.stderr.write(`\nSaved to ${report.pullRequest}\nTo push the branch and open a draft pull request: cbm pr --create\n`);
        return 0;
    }
    if (session.provider.simulated)
        throw new UsageError('This session used a simulated agent. Its branch is a demonstration and is not pushed or opened as a pull request.');
    if (!session.workspace || report.model.commits.length === 0)
        throw new UsageError('This session has no commits to open a pull request from.');
    if (store.isRunning())
        throw new UsageError('The session is still running.');
    const branch = session.workspace.branch;
    out(`\n  Pushing ${branch} to origin and opening a draft pull request against ${session.repo.baseBranch}.`);
    const push = await run('git', ['push', '-u', 'origin', branch], { cwd: root });
    if (push.exitCode !== 0)
        throw new UsageError(`git push failed:\n${push.stderr.trim()}`);
    const title = session.request.replace(/\s+/g, ' ').slice(0, 70);
    const pr = await run('gh', ['pr', 'create', '--draft', '--base', session.repo.baseBranch, '--head', branch, '--title', title, '--body-file', report.pullRequest], { cwd: root });
    if (pr.exitCode !== 0)
        throw new UsageError(`The branch was pushed, but "gh pr create" failed:\n${(pr.stderr || pr.spawnError || '').trim()}`);
    out(`  ${p.ok(p.sym.ok)} ${pr.stdout.trim()}\n`);
    return 0;
}
async function cmdKeepOrDiscard(args, discard) {
    const root = await repoRootOrThrow();
    const store = openSession(root, args.positional[0]);
    if (store.isRunning())
        throw new UsageError(`Session ${store.id} is running. Stop it first with "cbm stop".`);
    const { session } = store.load();
    if (!session.workspace) {
        out(`\n  Session ${store.id} has no worktree or branch.\n`);
        return 0;
    }
    const { path, branch } = session.workspace;
    const hasBranch = await git.branchExists(root, branch);
    if (!hasBranch) {
        out(`\n  Session ${store.id} was already discarded: branch ${branch} and its worktree are gone. The report and evidence stay in ${store.dir}.\n`);
        return 0;
    }
    if (!discard && !existsSync(path)) {
        out(`\n  The worktree was already removed. The work is on branch ${branch}:`);
        out(`    git switch ${branch}\n`);
        return 0;
    }
    if (discard && !args.flags.yes) {
        out(`\n  This removes the worktree and deletes branch ${branch} (${count(session.requirements.reduce((n, r) => n + r.commits.length, 0), 'commit')}).`);
        out(`  The report and evidence stay in ${store.dir}.`);
        out(`  To go ahead: cbm discard ${store.id} --yes\n`);
        return 1;
    }
    await git.removeWorktree(root, path);
    if (discard) {
        await git.deleteBranch(root, branch);
        store.event('discarded', `Worktree removed and branch ${branch} deleted at the developer's request.`);
        out(`\n  ${p.ok(p.sym.ok)} Removed the worktree and deleted ${branch}. Your checkout was not changed.\n`);
    }
    else {
        store.event('kept', `Worktree removed; branch ${branch} kept.`);
        out(`\n  ${p.ok(p.sym.ok)} Removed the worktree. The work is on branch ${branch}:`);
        out(`    git switch ${branch}\n`);
    }
    return 0;
}
async function cmdHistory(args) {
    const root = await repoRootOrThrow();
    const rows = [];
    for (const id of listSessionIds(root)) {
        try {
            const store = new SessionStore(root, id);
            const { session } = store.load();
            const ledger = summarize(session.requirements);
            const state = sessionState(session, store.isRunning());
            const request = session.request.replace(/\s+/g, ' ').trim();
            rows.push({
                id,
                started: session.createdAt,
                status: session.status,
                state: state.word,
                tone: state.tone,
                discarded: await branchGone(root, session),
                verified: ledger.verified,
                total: ledger.total,
                activeMs: activeMs(session),
                branch: session.workspace?.branch,
                request: request.length > 80 ? `${request.slice(0, 77).trimEnd()}...` : request,
            });
        }
        catch {
            rows.push({ id, status: 'unreadable' });
        }
    }
    if (args.flags.json) {
        out(JSON.stringify(rows, null, 2));
        return 0;
    }
    banner('history');
    if (rows.length === 0)
        out('  No sessions yet. Start one with: cbm start "what you want done"');
    for (const row of rows) {
        if (row.status === 'unreadable') {
            out(`  ${p.bad(p.sym.bad)} ${row.id}  ${p.dim('state file unreadable')}`);
            continue;
        }
        out(`  ${toneMark(row.tone)} ${row.id}  ${pad(String(row.state), 12)}${pad(`${row.verified}/${row.total} verified`, 16)}${p.dim(formatDuration(row.activeMs))}${row.discarded ? `  ${p.dim('(discarded)')}` : ''}`);
        out(`      ${p.dim(String(row.request))}`);
    }
    out('');
    return 0;
}
async function cmdConfig(args) {
    const root = await repoRootOrThrow();
    const [action, key, ...rest] = args.positional;
    if (action === 'set') {
        if (!key || rest.length === 0)
            throw new UsageError('Usage: cbm config set <key> <value>   for example: cbm config set limits.maxAttemptsPerRequirement 2');
        setConfigValue(root, key, rest.join(' '));
        out(`\n  ${p.ok(p.sym.ok)} ${key} saved to ${configPath(root)}\n`);
        return 0;
    }
    const config = loadConfig(root);
    if (action === 'get') {
        if (!key)
            throw new UsageError('Usage: cbm config get <key>');
        let value = config;
        for (const part of key.split('.'))
            value = value?.[part];
        if (value === undefined)
            throw new UsageError(`No setting named "${key}".`);
        out(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
        return 0;
    }
    if (action && action !== 'show')
        throw new UsageError('Usage: cbm config [show | get <key> | set <key> <value>]');
    out(JSON.stringify(config, null, 2));
    process.stderr.write(`\n${existsSync(configPath(root)) ? 'Project settings' : 'Defaults (no project settings file yet)'}: ${configPath(root)}\n`);
    return 0;
}
async function cmdAudit(args) {
    const result = await auditBranch(process.cwd(), str(args.flags, 'base'));
    if (args.flags.json) {
        out(JSON.stringify(result, null, 2));
        return result.blocking > 0 ? 1 : 0;
    }
    banner('audit');
    out(`  ${p.dim('Branch')}  ${result.branch} compared with ${result.baseRef} (${result.base.slice(0, 8)})`);
    out(`  ${p.dim('Change')}  ${count(result.files.length, 'file')}, +${result.files.reduce((n, f) => n + f.added, 0)} / -${result.files.reduce((n, f) => n + f.deleted, 0)}`);
    if (result.uncommitted > 0)
        out(`  ${p.warn(p.sym.warn)} ${result.uncommitted} uncommitted file${result.uncommitted === 1 ? ' is' : 's are'} not included; only commits are audited.`);
    out('');
    const shown = result.findings.filter((f) => f.severity !== 'info');
    if (result.base === result.head) {
        out(`  ${p.warn(p.sym.warn)} ${result.branch} has no commits beyond ${result.baseRef}, so there is nothing to audit.`);
        out(`  ${p.dim('Switch to the branch you want checked, or pass another base: cbm audit --base <branch>')}`);
    }
    else if (shown.length === 0) {
        out(`  ${p.ok(p.sym.ok)} No weakened checks, protected-path changes or new dependencies found.`);
        out(`  ${p.dim('This is a diff-based audit. It does not prove the change is correct.')}`);
    }
    for (const f of shown) {
        out(`  ${isBlocking(f) ? p.bad(p.sym.bad) : p.warn(p.sym.warn)} ${p.dim(`[${f.severity}] ${f.rule}`)} ${f.message}`);
        if (f.detail)
            out(`      ${p.dim(f.detail)}`);
    }
    out('');
    return result.blocking > 0 ? 1 : 0;
}
async function cmdTemplates() {
    const root = await git.mainRepoRoot(process.cwd());
    banner('templates');
    const seen = new Set();
    for (const dir of templateDirs(root)) {
        if (!existsSync(dir))
            continue;
        for (const file of readdirSync(dir)
            .filter((f) => f.endsWith('.md'))
            .sort()) {
            const name = file.replace(/\.md$/, '');
            if (seen.has(name))
                continue;
            seen.add(name);
            const summary = /^<!--\s*([\s\S]*?)\s*-->/.exec(readFileSync(join(dir, file), 'utf8'))?.[1] ?? '';
            out(`  ${pad(name, 22)}${p.dim(summary.replace(/\s+/g, ' '))}`);
        }
    }
    out('');
    out(`  Use one:   cbm start --template fix-failing-tests "the checkout module"`);
    out('  Add yours: .codebymorning/templates/<name>.md  (use {{request}} where your words go)');
    out('');
    return 0;
}
// -------------------------------------------------------------------- main
export async function main(argv) {
    let code = 0;
    try {
        const args = parseArgs(argv);
        assertKnownFlags(args);
        if (args.flags.version || args.command === 'version') {
            out(packageVersion());
        }
        else if (args.flags.help || args.command === '' || args.command === 'help') {
            out(HELP);
        }
        else {
            switch (args.command) {
                case 'demo':
                    code = await cmdDemo(args);
                    break;
                case 'doctor':
                    code = await cmdDoctor(args);
                    break;
                case 'plan':
                    code = await cmdPlan(args);
                    break;
                case 'start':
                    code = await cmdStart(args);
                    break;
                case 'run':
                    code = await cmdRun(args);
                    break;
                case 'resume':
                    code = await cmdResume(args);
                    break;
                case 'status':
                    code = await cmdStatus(args);
                    break;
                case 'stop':
                    code = await cmdStop(args);
                    break;
                case 'report':
                    code = await cmdReport(args);
                    break;
                case 'review':
                    code = await cmdReview(args);
                    break;
                case 'fix':
                    code = await cmdFix(args);
                    break;
                case 'pr':
                    code = await cmdPr(args);
                    break;
                case 'keep':
                    code = await cmdKeepOrDiscard(args, false);
                    break;
                case 'discard':
                    code = await cmdKeepOrDiscard(args, true);
                    break;
                case 'history':
                    code = await cmdHistory(args);
                    break;
                case 'config':
                    code = await cmdConfig(args);
                    break;
                case 'audit':
                    code = await cmdAudit(args);
                    break;
                case 'templates':
                    code = await cmdTemplates();
                    break;
                case 'hook':
                    code = args.positional[0] === 'guard' ? await runGuardHook(args.positional[1]) : 2;
                    break;
                default:
                    throw new UsageError(`Unknown command "${args.command}". Run "cbm help" to see what is available.`);
            }
        }
    }
    catch (err) {
        if (err instanceof UserError || err instanceof SessionError || err instanceof ConfigError || err instanceof PlanError) {
            process.stderr.write(`\n  ${p.bad(p.sym.bad)} ${err.message}\n\n`);
            code = 1;
        }
        else {
            process.stderr.write(`\n  ${p.bad(p.sym.bad)} Unexpected error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n  Please report this at https://github.com/aravindmarri/CodeByMorning/issues\n\n`);
            code = 1;
        }
    }
    process.exitCode = code;
}
