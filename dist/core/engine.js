import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ensureDir, sha256 } from '../util/fs.js';
import { killTree, sleep as realSleep } from '../util/proc.js';
import { redact } from '../util/redact.js';
import { stripAnsi } from '../util/term.js';
import { formatDuration, nowIso } from '../util/time.js';
import { commandAllowed, compareWithBaseline, defaultAllowedCommands, runCheck } from './checks.js';
import { detect } from './detect.js';
import * as git from './git.js';
import { DIFF_INCOMPLETE, isBlocking, scanIntegrity } from './integrity.js';
import { buildLedger, deferBlockedDependents, nextRunnable, setStatus } from './ledger.js';
import { isManifest, scanScope } from './scope.js';
import { slugify } from './session.js';
class Paused extends Error {
    reason;
    detail;
    constructor(reason, detail) {
        super(detail);
        this.reason = reason;
        this.detail = detail;
    }
}
/** Shortest wait before asking a provider again after a usage limit, whatever reset time it reported. */
const MIN_USAGE_WAIT_MS = 60_000;
/** Usage-limit waits in a row for one requirement before the session pauses instead. */
const MAX_USAGE_WAITS = 3;
/** Milliseconds the engine has actually been running across all segments. */
export function activeMs(session, now = Date.now()) {
    return session.segments.reduce((sum, s) => sum + ((s.end ? Date.parse(s.end) : now) - Date.parse(s.start)), 0);
}
export class Engine {
    options;
    store;
    provider;
    session;
    child;
    findingSeq = 0;
    sleep;
    now;
    constructor(options) {
        this.options = options;
        this.store = options.store;
        this.provider = options.provider;
        this.sleep = options.sleep ?? realSleep;
        this.now = options.now ?? Date.now;
    }
    async run() {
        this.store.acquireLock();
        const stopWatcher = setInterval(() => {
            if (this.store.stopRequested() && this.child)
                killTree(this.child);
        }, 1000);
        stopWatcher.unref();
        try {
            const loaded = this.store.load();
            this.session = loaded.session;
            this.findingSeq = this.session.findings.length;
            if (loaded.recovered)
                this.emit('recovery', 'The session file was damaged; the last good copy was restored.');
            const resuming = this.session.segments.length > 0;
            if (resuming)
                this.session.resumeCount++;
            this.session.status = 'running';
            delete this.session.pauseReason;
            delete this.session.pauseDetail;
            this.session.segments.push({ start: nowIso() });
            this.save();
            this.emit(resuming ? 'resumed' : 'started', resuming ? 'Session resumed.' : `Session started with the ${this.provider.name} provider${this.provider.simulated ? ' (simulated agent)' : ''}.`);
            try {
                await this.prepareWorkspace(resuming);
                await this.baseline();
                await this.plan();
                if (this.options.planOnly) {
                    this.session.status = 'planned';
                    this.emit('planned', `Plan ready: ${this.session.requirements.length} requirements.`);
                }
                else {
                    await this.workThroughLedger();
                    await this.finalVerification();
                    await this.independentReview();
                    this.noteUnreviewed();
                    await this.finish();
                }
            }
            catch (err) {
                if (err instanceof Paused) {
                    this.pause(err.reason, err.detail);
                }
                else {
                    if (err instanceof git.WorktreeTamperedError) {
                        this.addFinding({ source: 'engine', rule: 'worktree-git-file-changed', severity: 'critical', message: redact(err.message) });
                    }
                    this.session.status = 'paused';
                    this.session.pauseReason = 'error';
                    this.session.pauseDetail = redact(err instanceof Error ? err.message : String(err));
                    this.emit('error', `Stopped on an unexpected error: ${this.session.pauseDetail}`);
                }
            }
            await this.checkOriginalCheckout();
        }
        finally {
            clearInterval(stopWatcher);
            if (this.session) {
                const open = this.session.segments[this.session.segments.length - 1];
                if (open && !open.end)
                    open.end = nowIso();
                this.save();
                try {
                    await this.options.onFinish?.(this.session);
                }
                catch (err) {
                    this.emit('error', `The report could not be written: ${err.message}`);
                }
            }
            this.store.releaseLock();
        }
        return this.session;
    }
    // ---------------------------------------------------------------- helpers
    save() {
        this.store.save(this.session);
    }
    emit(type, message, requirementId) {
        const event = this.store.event(type, message, requirementId ? { requirementId } : {});
        this.options.onEvent?.(event);
    }
    get cwd() {
        return this.session.workspace.path;
    }
    get checkpoint() {
        return this.session.workspace.lastCheckpoint;
    }
    pause(reason, detail) {
        this.session.status = reason === 'user_stop' ? 'stopped' : 'paused';
        this.session.pauseReason = reason;
        this.session.pauseDetail = detail;
        this.emit('paused', detail);
    }
    /** Time left before the engine must stop starting new work. */
    remainingMs() {
        const limits = this.session.config.limits;
        let remaining = limits.maxDurationMinutes * 60_000 - activeMs(this.session, this.now());
        if (this.session.deadline) {
            remaining = Math.min(remaining, Date.parse(this.session.deadline) - this.now());
        }
        return remaining;
    }
    guard() {
        if (this.store.stopRequested())
            throw new Paused('user_stop', 'Stopped at your request. Progress is saved; continue with "cbm resume".');
        const reserve = this.session.config.limits.reserveMinutes * 60_000;
        if (this.remainingMs() <= reserve) {
            throw new Paused('deadline', 'The time budget for this session is used up. Unfinished requirements stay pending; continue with "cbm resume".');
        }
    }
    addFinding(f) {
        const duplicate = this.session.findings.find((x) => x.rule === f.rule && x.file === f.file && x.message === f.message && x.requirementId === f.requirementId && x.resolution === (f.resolution ?? 'open'));
        if (duplicate)
            return duplicate;
        const finding = { id: `F${++this.findingSeq}`, at: nowIso(), resolution: 'open', ...f };
        this.session.findings.push(finding);
        return finding;
    }
    providerContext(timeoutMs) {
        return {
            cwd: this.cwd,
            session: this.session,
            sessionDir: this.store.dir,
            timeoutMs,
            onSpawn: (child) => {
                this.child = child;
                child.on('close', () => {
                    if (this.child === child)
                        this.child = undefined;
                });
            },
        };
    }
    /**
     * Only the engine moves the session branch. If an agent committed, switched branch or detached
     * HEAD, HEAD goes back onto the session branch at the last checkpoint with the files left as
     * they are, so that work is judged and checkpointed like any other change.
     */
    async restoreHead(requirementId) {
        const ws = this.session.workspace;
        const branch = await git.currentBranch(ws.path);
        if (branch === ws.branch && (await git.headCommit(ws.path)) === ws.lastCheckpoint)
            return;
        if (branch !== ws.branch)
            await git.git(ws.path, ['symbolic-ref', 'HEAD', `refs/heads/${ws.branch}`]);
        await git.git(ws.path, ['reset', '-q', '--soft', ws.lastCheckpoint]);
        this.addFinding({
            source: 'engine',
            rule: 'agent-moved-head',
            severity: 'low',
            message: 'The agent committed or switched branches in the worktree. The session branch was put back at the last verified checkpoint and the changes were kept for verification.',
            ...(requirementId ? { requirementId } : {}),
            resolution: 'reverted',
        });
        this.emit('recovery', 'The agent moved the session branch; it was put back at the last verified checkpoint with the changes kept.', requirementId);
    }
    /** Keep rejected or interrupted work as a patch, then return the worktree to the last checkpoint. */
    async shelve(label) {
        await git.stageAll(this.cwd);
        const patch = patchText(await git.git(this.cwd, ['diff', '--cached', '--binary', this.checkpoint], { maxOutputBytes: git.scanLimits.diffChars }));
        let file;
        if (patch.trim() !== '') {
            ensureDir(this.store.evidenceDir);
            const name = `${label}.patch`.replace(/[^\w.-]+/g, '_');
            writeFileSync(join(this.store.evidenceDir, name), redact(patch), 'utf8');
            file = `evidence/${name}`;
        }
        await git.resetHard(this.cwd, this.checkpoint);
        return file;
    }
    // ------------------------------------------------------------- workspace
    async prepareWorkspace(resuming) {
        const root = this.session.repo.root;
        await git.excludeLocally(root, ['.codebymorning/sessions/', '.codebymorning/worktrees/']);
        if (!this.session.workspace) {
            const suffix = this.session.id.slice(-4);
            const branch = `cbm/${slugify(this.session.request)}-${suffix}`;
            const path = resolve(git.realPath(root), this.session.config.worktreeDir, this.session.id);
            await git.addWorktree(root, path, branch, this.session.repo.baseCommit);
            this.session.workspace = { path, branch, lastCheckpoint: this.session.repo.baseCommit };
            this.save();
            this.emit('workspace', `Working in an isolated worktree on branch ${branch}. Your checkout is not touched.`);
            return;
        }
        // Recovery: prove the workspace is in a state we understand before doing anything.
        const ws = this.session.workspace;
        if (!existsSync(join(ws.path, '.git'))) {
            if (!(await git.branchExists(root, ws.branch))) {
                throw new Error(`The session branch ${ws.branch} no longer exists, so this session cannot be resumed.`);
            }
            await git.git(root, ['worktree', 'prune'], { allowFail: true });
            await git.git(root, ['worktree', 'add', ws.path, ws.branch]);
            this.emit('recovery', 'The worktree was missing and has been recreated from the session branch.');
        }
        const branch = await git.currentBranch(ws.path);
        if (branch !== ws.branch) {
            this.addFinding({ source: 'engine', rule: 'unexpected-branch', severity: 'medium', message: `The worktree was on "${branch}" instead of ${ws.branch}. It was switched back before resuming.` });
            await this.shelve(`recovered-${Date.now()}`);
            await git.git(ws.path, ['checkout', '-q', ws.branch]);
            this.emit('recovery', `The worktree was on an unexpected branch (${branch}); switched back to ${ws.branch}.`);
        }
        const head = await git.headCommit(ws.path);
        if (head !== ws.lastCheckpoint) {
            if (head && (await git.isAncestor(ws.path, ws.lastCheckpoint, head))) {
                // A commit exists that the ledger never recorded (a crash between commit and save).
                // Keep it as a patch and return to the last recorded checkpoint so nothing is applied twice.
                const patch = patchText(await git.git(ws.path, ['diff', '--binary', ws.lastCheckpoint, head], { maxOutputBytes: git.scanLimits.diffChars }));
                ensureDir(this.store.evidenceDir);
                const name = `unrecorded-${head.slice(0, 8)}.patch`;
                writeFileSync(join(this.store.evidenceDir, name), redact(patch), 'utf8');
                await git.resetHard(ws.path, ws.lastCheckpoint);
                this.emit('recovery', `Found a commit the ledger had not recorded; saved it as evidence/${name} and returned to the last verified checkpoint.`);
            }
            else {
                throw new Error(`The session branch ${ws.branch} no longer contains the last verified checkpoint (${ws.lastCheckpoint.slice(0, 8)}). It was changed outside CodeByMorning, so resuming would be unsafe. Review the branch by hand.`);
            }
        }
        if ((await git.status(ws.path)).length > 0) {
            const file = await this.shelve(`recovered-${Date.now()}`);
            this.emit('recovery', `Unfinished changes from the interrupted run were saved${file ? ` as ${file}` : ''} and the worktree returned to the last checkpoint.`);
        }
        for (const attempt of this.session.attempts) {
            if (!attempt.endedAt) {
                attempt.endedAt = nowIso();
                attempt.outcome = 'interrupted';
                const req = this.session.requirements.find((r) => r.id === attempt.requirementId);
                if (req)
                    req.attempts = Math.max(0, req.attempts - 1); // an interrupted attempt does not use up the budget
            }
        }
        for (const req of this.session.requirements) {
            if (req.status === 'in_progress')
                setStatus(req, 'pending', 'The run was interrupted during this requirement.');
        }
        if (resuming)
            this.save();
    }
    // -------------------------------------------------------------- baseline
    async baseline() {
        if (this.session.stack.length === 0 && this.session.checks.length === 0) {
            const detection = detect(this.cwd);
            this.session.stack = detection.stack;
            this.session.checks = this.session.config.checks.length > 0 ? this.session.config.checks : detection.checks;
            this.session.config.allowedCommands = [...new Set([...this.session.config.allowedCommands, ...defaultAllowedCommands(this.session.checks, detection.stack)])];
            this.session.planNotes.push(...detection.notes);
            this.save();
        }
        if (!this.session.setupDone && this.session.config.setup.length > 0) {
            for (const command of this.session.config.setup) {
                this.emit('setup', `Preparing the worktree: ${command}`);
                const run = await runCheck({ id: `setup-${this.session.config.setup.indexOf(command) + 1}`, name: 'Setup', kind: 'custom', command }, {
                    cwd: this.cwd,
                    phase: 'baseline',
                    evidenceDir: this.store.evidenceDir,
                    label: 'setup',
                    defaultTimeoutSec: this.session.config.limits.checkTimeoutSec,
                    keepEnv: this.session.config.keepEnv,
                });
                if (!run.passed)
                    this.session.planNotes.push(`Setup command "${command}" failed (${describeRun(run)}). Checks may fail for that reason; see ${run.logFile}.`);
            }
            if ((await git.status(this.cwd)).length > 0) {
                this.session.planNotes.push('Setup commands changed tracked or unignored files in the worktree; those changes were discarded.');
                await git.resetHard(this.cwd, this.checkpoint);
            }
            this.session.setupDone = true;
            this.save();
        }
        if (this.session.baseline.length > 0 || this.session.checks.length === 0)
            return;
        this.emit('baseline', `Recording the baseline: ${this.session.checks.map((c) => c.name.toLowerCase()).join(', ')}.`);
        const runs = [];
        for (const check of this.session.checks) {
            runs.push(await runCheck(check, {
                cwd: this.cwd,
                phase: 'baseline',
                evidenceDir: this.store.evidenceDir,
                label: 'baseline',
                defaultTimeoutSec: this.session.config.limits.checkTimeoutSec,
                keepEnv: this.session.config.keepEnv,
            }));
        }
        this.session.baseline = runs;
        this.save();
        const failing = runs.filter((r) => !r.passed);
        if (failing.length > 0) {
            this.emit('baseline', `Pre-existing failures recorded (these are not blamed on this session): ${failing.map((r) => describeRun(r)).join('; ')}.`);
        }
        else {
            this.emit('baseline', 'Baseline is green.');
        }
    }
    // ------------------------------------------------------------------ plan
    async plan() {
        if (this.session.requirements.length > 0)
            return;
        let raw = this.options.plan;
        if (raw === undefined) {
            this.guardStopOnly();
            this.emit('plan', 'Turning the request into traceable requirements.');
            const detection = detect(this.cwd);
            const result = await this.provider.plan(this.providerContext(Math.min(this.session.config.limits.attemptTimeoutSec * 1000, Math.max(60_000, this.remainingMs()))), {
                request: this.session.request,
                stack: this.session.stack,
                checkCommands: this.session.checks.map((c) => c.command),
                allowedCommands: this.session.config.allowedCommands,
                instructionFiles: detection.instructionFiles,
            });
            this.session.usage.providerCalls++;
            await this.restoreHead();
            if (!result.ok) {
                if (result.kind === 'usage_limit')
                    this.session.usage.usageLimitHits++;
                throw this.failureToPause(result, 'Planning');
            }
            this.session.usage.reportedCostUsd += result.costUsd ?? 0;
            raw = result.plan;
            if ((await git.status(this.cwd)).length > 0) {
                await this.shelve('planner-changes');
                this.addFinding({ source: 'engine', rule: 'planner-modified-files', severity: 'low', message: 'The planning step changed files; those changes were discarded.', resolution: 'reverted' });
            }
        }
        const { requirements, notes } = buildLedger(raw, this.session.request);
        for (const req of requirements) {
            for (const spec of req.verification) {
                if (spec.kind !== 'command' || !spec.command)
                    continue;
                const verdict = commandAllowed(spec.command, this.session.config.allowedCommands);
                if (!verdict.allowed) {
                    this.session.planNotes.push(`${spec.id}: "${spec.command}" will not be run because ${verdict.reason}. It is listed as a manual step.`);
                    spec.description = `${spec.description} (not run automatically: ${spec.command})`;
                    spec.kind = 'manual';
                    delete spec.command;
                }
            }
        }
        this.session.requirements = requirements;
        this.session.planNotes.push(...notes);
        this.save();
        this.emit('plan', `Ledger created with ${requirements.length} requirement${requirements.length === 1 ? '' : 's'}.`);
    }
    guardStopOnly() {
        if (this.store.stopRequested())
            throw new Paused('user_stop', 'Stopped at your request. Progress is saved; continue with "cbm resume".');
    }
    failureToPause(failure, what) {
        if (failure.kind === 'usage_limit') {
            return new Paused('usage_limit', `${what} hit the provider's usage limit${failure.resetAt ? ` (resets ${failure.resetAt})` : ''}. Continue with "cbm resume" once it resets.`);
        }
        if (failure.kind === 'unavailable')
            return new Paused('provider_unavailable', `${what} could not run: ${failure.message}`);
        return new Paused('error', `${what} failed: ${failure.message}`);
    }
    // ---------------------------------------------------------------- ledger
    async workThroughLedger() {
        for (;;) {
            deferBlockedDependents(this.session.requirements).forEach((r) => this.emit('deferred', `${r.id} deferred: a requirement it depends on did not complete.`, r.id));
            const req = nextRunnable(this.session.requirements);
            if (!req)
                break;
            this.guard();
            await this.processRequirement(req, 'implement', this.session.config.limits.maxAttemptsPerRequirement, this.lastFeedback(req));
            this.save();
        }
    }
    lastFeedback(req) {
        const last = [...this.session.attempts].reverse().find((a) => a.requirementId === req.id && a.outcome !== 'interrupted');
        return last?.summary && last.outcome !== 'verified' ? [`The previous attempt ended as "${last.outcome}".`] : [];
    }
    /** Drive one requirement through bounded attempts. Returns true when it ended verified or partially verified. */
    async processRequirement(req, purpose, budget, initialFeedback) {
        let feedback = initialFeedback;
        let used = purpose === 'correct' ? 0 : req.attempts;
        const signatures = new Map();
        const diffHashes = new Set();
        let stuckReason;
        while (used < budget) {
            this.guard();
            used++;
            req.attempts++;
            setStatus(req, 'in_progress', purpose === 'correct' ? 'Correcting after independent review.' : `Attempt ${req.attempts} started.`);
            const attempt = { requirementId: req.id, number: req.attempts, purpose, startedAt: nowIso() };
            this.session.attempts.push(attempt);
            this.save();
            this.emit('attempt', `${req.id} ${req.title}: attempt ${req.attempts}${purpose === 'correct' ? ' (correction)' : ''}.`, req.id);
            let flow;
            try {
                flow = await this.attempt(req, attempt, { purpose, feedback, signatures, diffHashes });
            }
            finally {
                attempt.endedAt = nowIso();
                this.save();
            }
            if (flow.kind === 'done')
                return true;
            if (flow.kind === 'stop') {
                stuckReason = flow.reason;
                break;
            }
            if (flow.uncounted) {
                used--;
                req.attempts--;
            }
            feedback = flow.feedback;
        }
        const patch = await this.shelve(`${req.id}-unfinished`);
        if (purpose === 'correct')
            return false;
        if (req.status !== 'blocked') {
            const reason = stuckReason ?? `Not verified after ${req.attempts} attempt${req.attempts === 1 ? '' : 's'}.`;
            setStatus(req, 'failed', `${reason}${patch ? ` The last attempt is saved as ${patch}.` : ''}`);
            this.emit('failed', `${req.id} not completed: ${reason}`, req.id);
        }
        return false;
    }
    async attempt(req, attempt, state) {
        const limits = this.session.config.limits;
        const timeoutMs = Math.max(30_000, Math.min(limits.attemptTimeoutSec * 1000, this.remainingMs() - limits.reserveMinutes * 60_000));
        const input = {
            requirement: req,
            attempt: attempt.number,
            purpose: state.purpose,
            feedback: state.feedback,
            others: this.session.requirements.filter((r) => r.id !== req.id).map((r) => ({ id: r.id, title: r.title, status: r.status })),
        };
        const started = this.now();
        const ignoredBefore = await git.ignoredEntries(this.cwd);
        const result = await this.provider.implement(this.providerContext(timeoutMs), input);
        attempt.providerDurationMs = this.now() - started;
        this.session.usage.providerCalls++;
        await this.restoreHead(req.id);
        if (result.ok || result.kind !== 'usage_limit')
            state.signatures.delete('usage-limit-wait');
        if (this.store.stopRequested()) {
            attempt.outcome = 'interrupted';
            attempt.patchFile = await this.shelve(`${req.id}-a${attempt.number}-stopped`);
            req.attempts--;
            setStatus(req, 'pending', 'Stopped during this requirement.');
            throw new Paused('user_stop', 'Stopped at your request. Progress is saved; continue with "cbm resume".');
        }
        if (!result.ok) {
            attempt.summary = redact(result.message).slice(0, 500);
            if (result.kind === 'usage_limit') {
                attempt.outcome = 'usage_limit';
                this.session.usage.usageLimitHits++;
                const waits = (state.signatures.get('usage-limit-wait') ?? 0) + 1;
                state.signatures.set('usage-limit-wait', waits);
                // A reset time that has already passed says nothing about when the limit really lifts, so the wait never drops below a minimum.
                const waitMs = result.resetAt ? Math.max(MIN_USAGE_WAIT_MS, Date.parse(result.resetAt) - this.now() + 60_000) : Number.NaN;
                const canWait = Number.isFinite(waitMs) && waits <= MAX_USAGE_WAITS && waitMs <= limits.maxUsageWaitMinutes * 60_000 && waitMs < this.remainingMs() - limits.reserveMinutes * 60_000;
                if (canWait) {
                    this.emit('usage_limit', `Usage limit reached. Waiting ${formatDuration(waitMs)} for it to reset, then continuing.`, req.id);
                    await this.waitInterruptibly(waitMs);
                    return { kind: 'retry', feedback: state.feedback, uncounted: true };
                }
                attempt.patchFile = await this.shelve(`${req.id}-a${attempt.number}-usage-limit`);
                req.attempts--;
                setStatus(req, 'pending', 'Paused by a usage limit.');
                throw this.failureToPause(result, `${req.id}`);
            }
            if (result.kind === 'unavailable') {
                attempt.outcome = 'provider_error';
                attempt.patchFile = await this.shelve(`${req.id}-a${attempt.number}-unavailable`);
                req.attempts--;
                setStatus(req, 'pending', 'The AI provider was unavailable.');
                throw this.failureToPause(result, `${req.id}`);
            }
            attempt.outcome = result.kind === 'timeout' ? 'timeout' : 'provider_error';
            this.emit('attempt', `${req.id}: the agent ${result.kind === 'timeout' ? 'ran out of time' : 'ended with an error'}.`, req.id);
            if (result.kind === 'timeout' && this.remainingMs() <= limits.reserveMinutes * 60_000) {
                attempt.patchFile = await this.shelve(`${req.id}-a${attempt.number}-deadline`);
                req.attempts--;
                setStatus(req, 'pending', 'The session ran out of time during this requirement.');
                throw new Paused('deadline', 'The time budget for this session is used up. Continue with "cbm resume".');
            }
            return {
                kind: 'retry',
                feedback: [
                    result.kind === 'timeout'
                        ? 'The previous attempt ran out of time. Make the smallest change that satisfies the acceptance criteria.'
                        : `The previous attempt ended with an error: ${attempt.summary}`,
                ],
            };
        }
        this.session.usage.reportedCostUsd += result.costUsd ?? 0;
        attempt.claim = result.claim;
        attempt.summary = redact(result.summary).slice(0, 2000);
        if (result.costUsd !== undefined)
            attempt.costUsd = result.costUsd;
        req.claim = result.claim;
        req.claimSummary = attempt.summary;
        // 1. Scope: undo anything outside what the user authorised, before looking at anything else.
        await git.stageAll(this.cwd);
        let files = await git.changedFiles(this.cwd, this.checkpoint);
        const scope = scanScope({ files, config: this.session.config, requirements: this.session.requirements, manifests: await this.manifests(files, this.checkpoint) });
        const toRevert = scope.filter((f) => f.revert && f.file).map((f) => f.file);
        if (toRevert.length > 0) {
            await git.restorePaths(this.cwd, this.checkpoint, toRevert);
            await git.stageAll(this.cwd);
            files = await git.changedFiles(this.cwd, this.checkpoint);
            this.emit('scope', `${req.id}: reverted ${toRevert.length} out-of-scope change${toRevert.length === 1 ? '' : 's'} (${toRevert.slice(0, 3).join(', ')}${toRevert.length > 3 ? ', ...' : ''}).`, req.id);
        }
        for (const f of scope)
            this.recordScope(f, req.id);
        // Git-ignored files never appear in a diff, so new ones are dealt with here, before anything is run.
        for (const entry of await git.removeNewIgnored(this.cwd, ignoredBefore, this.session.config.protectedPaths)) {
            this.addFinding({
                source: 'scope',
                rule: entry.protectedBy ? 'protected-path' : 'ignored-file-created',
                severity: entry.protectedBy ? 'high' : 'medium',
                requirementId: req.id,
                file: entry.path,
                message: entry.protectedBy
                    ? `${entry.path} is protected (${entry.protectedBy}) and was created as a git-ignored file. It was removed.`
                    : `${entry.path} was created as a git-ignored file, which no diff would show. It was removed before verification.`,
                resolution: 'reverted',
            });
        }
        if (result.claim === 'blocked') {
            attempt.outcome = 'blocked';
            attempt.patchFile = await this.shelve(`${req.id}-a${attempt.number}-blocked`);
            req.blocker = redact(result.blocker ?? result.summary).slice(0, 500);
            setStatus(req, 'blocked', req.blocker);
            this.emit('blocked', `${req.id} blocked: ${req.blocker}`, req.id);
            return { kind: 'stop', reason: req.blocker };
        }
        attempt.filesChanged = files.length;
        if (files.length === 0) {
            attempt.outcome = 'no_changes';
            const repeats = (state.signatures.get('no-changes') ?? 0) + 1;
            state.signatures.set('no-changes', repeats);
            this.emit('attempt', `${req.id}: the agent reported "${result.claim}" but changed no files.`, req.id);
            if (repeats >= 2)
                return { kind: 'stop', reason: 'Stopped: two attempts in a row changed nothing.' };
            const scopeNote = toRevert.length > 0 ? ` Your changes to ${toRevert.join(', ')} were reverted because those paths are outside the authorised scope.` : '';
            return { kind: 'retry', feedback: [`You reported "${result.claim}" but no files in scope were changed.${scopeNote} Implement the requirement, or report blocked with the reason.`] };
        }
        const scanned = await git.diffForScan(this.cwd, this.checkpoint);
        const diff = scanned.text;
        // A diff too long to read whole is told apart from another by its per-file line counts as well.
        attempt.diffHash = sha256(scanned.complete ? diff : `${diff}\n${JSON.stringify(files)}`);
        if (state.diffHashes.has(attempt.diffHash)) {
            attempt.outcome = 'stuck';
            return { kind: 'stop', reason: 'Stopped: the agent produced the same change again after it was rejected.' };
        }
        state.diffHashes.add(attempt.diffHash);
        // 2. Integrity: was anything changed to make checks pass rather than to make the code right?
        const integrity = scanIntegrity({
            files,
            diff,
            ...(scanned.complete ? {} : { incompleteAt: scanned.limit }),
            packageJson: await this.packageJsonChange(files, this.checkpoint),
        });
        const cumulative = await git.changedFiles(this.cwd, this.session.repo.baseCommit);
        const overLimit = scanScope({ files: cumulative, config: { ...this.session.config, protectedPaths: [], allowedPaths: [] }, requirements: [], manifests: [] }).filter((f) => f.severity === 'high');
        // A diff that could not be read whole is not a reason to reject the change; it limits how far the change can be verified.
        const blocking = [...integrity.filter((f) => isBlocking(f) && f.rule !== DIFF_INCOMPLETE), ...overLimit];
        if (blocking.length > 0) {
            attempt.outcome = 'integrity_rejected';
            for (const f of integrity)
                this.recordDiffFinding(f, req.id);
            for (const f of overLimit)
                this.recordScope(f, req.id);
            this.emit('rejected', `${req.id}: claimed "${result.claim}", rejected by integrity checks: ${blocking.map((b) => b.message).join(' ')}`, req.id);
            if (overLimit.length > 0) {
                return { kind: 'stop', reason: `Stopped: ${overLimit.map((f) => f.message).join(' ')}` };
            }
            return {
                kind: 'retry',
                feedback: [
                    'Your change was rejected before verification because it weakens the checks instead of fixing the code:',
                    ...blocking.map((b) => `- ${b.message}${b.detail ? ` (${b.detail})` : ''}`),
                    'Undo those changes and make the real implementation satisfy the existing checks.',
                ],
            };
        }
        // 3. Verification: the engine runs the checks itself. The agent's claim is not evidence.
        const label = `${req.id}-a${attempt.number}`;
        const failures = [];
        const failureKeys = [];
        const evidence = [];
        for (const spec of req.verification) {
            if (spec.kind !== 'command' || !spec.command)
                continue;
            const run = await runCheck({ id: spec.id, name: spec.description, kind: 'custom', command: spec.command }, { cwd: this.cwd, phase: 'attempt', evidenceDir: this.store.evidenceDir, label, defaultTimeoutSec: limits.checkTimeoutSec, keepEnv: this.session.config.keepEnv });
            evidence.push(toEvidence(run, spec.id));
            if (!run.passed) {
                failures.push(`Acceptance check failed: ${spec.command} (${describeRun(run)})\n${this.logTail(run)}`);
                failureKeys.push(`${spec.id}:${(run.tests?.failedNames ?? []).join(',')}:${run.exitCode}`);
            }
        }
        const runs = [];
        for (const check of this.session.checks) {
            runs.push(await runCheck(check, { cwd: this.cwd, phase: 'attempt', evidenceDir: this.store.evidenceDir, label, defaultTimeoutSec: limits.checkTimeoutSec, keepEnv: this.session.config.keepEnv }));
        }
        const regressions = compareWithBaseline(this.session.baseline, runs);
        for (const regression of regressions.filter((r) => r.kind !== 'fewer-tests')) {
            const run = runs.find((r) => r.checkId === regression.checkId);
            failures.push(`Regression: ${regression.detail}${regression.newFailures.length > 0 ? ` New failures: ${regression.newFailures.slice(0, 10).join('; ')}.` : ''}\n${this.logTail(run)}`);
            failureKeys.push(`${regression.checkId}:${regression.kind}:${regression.newFailures.join(',')}`);
        }
        // A check that was already failing without readable results gives nothing to compare a later failure with.
        // A tool that is missing both before and now never ran at all, so it is reported as unavailable instead.
        const uncomparable = runs.filter((run) => {
            const before = this.session.baseline.find((b) => b.checkId === run.checkId);
            return !run.passed && !before?.tests && !(before?.unavailable && run.unavailable);
        });
        // A failing check whose output was too long to keep every test result may hide a new failure in what was dropped.
        const unreadable = runs.filter((run) => {
            const before = this.session.baseline.find((b) => b.checkId === run.checkId);
            return !run.passed && !uncomparable.includes(run) && (run.outputIncomplete || before?.outputIncomplete);
        });
        for (const run of runs) {
            const regressed = regressions.some((r) => r.checkId === run.checkId && r.kind !== 'fewer-tests');
            const base = toEvidence(run);
            evidence.push({
                ...base,
                kind: 'regression',
                passed: !regressed,
                summary: regressed
                    ? `${base.summary}: worse than before the session`
                    : run.passed
                        ? `${base.summary}: no regressions`
                        : uncomparable.includes(run)
                            ? `${base.summary}: cannot be compared (it was already failing before the session and reported no test results)`
                            : unreadable.includes(run)
                                ? `${base.summary}: cannot be compared completely (it was already failing before the session, and its output was too long to read every test result)`
                                : `${base.summary}: no new failures (it was already failing before the session)`,
            });
        }
        req.evidence.push(...evidence);
        if (failures.length > 0) {
            attempt.outcome = 'verification_failed';
            attempt.failureSignature = sha256(failureKeys.sort().join('|'));
            const seen = (state.signatures.get(attempt.failureSignature) ?? 0) + 1;
            state.signatures.set(attempt.failureSignature, seen);
            this.emit('rejected', `${req.id}: claimed "${result.claim}", but verification failed (${failures.length} problem${failures.length === 1 ? '' : 's'}).`, req.id);
            if (seen >= 2)
                return { kind: 'stop', reason: 'Stopped: the same verification failure repeated, so further attempts were unlikely to help.' };
            return { kind: 'retry', feedback: ['Independent verification of your change failed. Fix the implementation (not the checks):', ...failures] };
        }
        // 4. Accepted: checkpoint it.
        await this.restoreHead(req.id);
        const commit = await git.commitStaged(this.cwd, commitMessage(req, attempt));
        if (!commit)
            throw new Error(`${req.id} passed verification but its changes could not be recorded as a checkpoint, so it was not marked as done.`);
        this.session.workspace.lastCheckpoint = commit;
        req.commits.push(commit);
        attempt.commit = commit;
        for (const e of evidence)
            e.commit = commit;
        req.changedFiles = [...new Set([...req.changedFiles, ...files.map((f) => f.path)])];
        for (const finding of this.session.findings) {
            if (finding.requirementId === req.id && finding.resolution === 'open' && isBlocking(finding) && finding.source === 'integrity')
                finding.resolution = 'corrected';
        }
        // Recorded after the earlier attempts' findings are settled, so a diff-incomplete finding for this change stays open.
        for (const f of integrity)
            this.recordDiffFinding(f, req.id);
        for (const regression of regressions.filter((r) => r.kind === 'fewer-tests')) {
            this.addFinding({ source: 'regression', rule: 'fewer-tests', severity: 'medium', message: regression.detail, requirementId: req.id });
        }
        const commandSpecs = req.verification.filter((v) => v.kind === 'command');
        const manualSpecs = req.verification.filter((v) => v.kind === 'manual');
        // Evidence that could not be read completely caps the requirement below verified, with the reason.
        const caveats = [];
        if (uncomparable.length > 0) {
            caveats.push(`${uncomparable.map((r) => r.name).join(', ')} was already failing before the session without readable test results, so new failures there cannot be ruled out`);
        }
        if (unreadable.length > 0) {
            caveats.push(`${unreadable.map((r) => r.name).join(', ')} was already failing and printed more output than could be read in full, so new failures there cannot be ruled out`);
        }
        if (!scanned.complete) {
            caveats.push(`its change was too large for the integrity scan to read completely (over ${scanned.limit.toLocaleString('en-US')} characters), so a weakened test in the unread part cannot be ruled out`);
        }
        if (commandSpecs.length > 0 && manualSpecs.length === 0 && caveats.length > 0) {
            attempt.outcome = 'partially_verified';
            setStatus(req, 'partially_verified', `Its acceptance checks passed, but ${caveats.join('; and ')}.`);
        }
        else if (commandSpecs.length > 0 && manualSpecs.length === 0) {
            attempt.outcome = 'verified';
            setStatus(req, 'verified', `All ${commandSpecs.length} acceptance check${commandSpecs.length === 1 ? '' : 's'} passed when run by the engine, with no regressions against the baseline.`);
        }
        else if (commandSpecs.length > 0) {
            attempt.outcome = 'partially_verified';
            setStatus(req, 'partially_verified', `Automated checks passed; ${manualSpecs.length} step${manualSpecs.length === 1 ? '' : 's'} need a human.`);
        }
        else if (runs.length > 0) {
            attempt.outcome = 'partially_verified';
            setStatus(req, 'partially_verified', 'The project checks show no regressions, but this requirement has no automated acceptance check of its own.');
        }
        else {
            attempt.outcome = 'partially_verified';
            setStatus(req, 'implemented', 'Changes were made, but there is no automated check to verify them.');
        }
        this.emit(req.status === 'verified' ? 'verified' : 'accepted', `${req.id} ${statusPhrase(req.status)} (checkpoint ${commit.slice(0, 8)}).`, req.id);
        return { kind: 'done' };
    }
    async waitInterruptibly(ms) {
        const until = this.now() + ms;
        while (this.now() < until) {
            if (this.store.stopRequested())
                throw new Paused('user_stop', 'Stopped at your request while waiting for a usage limit to reset.');
            await this.sleep(Math.min(15_000, Math.max(1, until - this.now())));
        }
    }
    logTail(run, lines = 40) {
        if (!run.logFile)
            return '';
        try {
            const text = stripAnsi(readFileSync(join(this.store.dir, run.logFile), 'utf8'));
            return text.split('\n').slice(-lines).join('\n').slice(-4000);
        }
        catch {
            return '';
        }
    }
    async manifests(files, base) {
        const result = [];
        for (const file of files.filter((f) => isManifest(f.path))) {
            const before = await git.showFile(this.cwd, base, file.path);
            const afterPath = join(this.cwd, file.path);
            const after = file.status === 'D' || !existsSync(afterPath) ? undefined : readFileSync(afterPath, 'utf8');
            result.push({ path: file.path, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) });
        }
        return result;
    }
    async packageJsonChange(files, base) {
        if (!files.some((f) => f.path === 'package.json'))
            return undefined;
        return (await this.manifests(files.filter((f) => f.path === 'package.json'), base))[0];
    }
    recordScope(f, requirementId) {
        this.addFinding({
            source: 'scope',
            rule: f.rule,
            severity: f.severity,
            message: f.message,
            requirementId,
            ...(f.file ? { file: f.file } : {}),
            ...(f.detail ? { detail: f.detail } : {}),
            resolution: f.revert ? 'reverted' : 'open',
        });
    }
    recordDiffFinding(f, requirementId) {
        this.addFinding({
            source: f.source,
            rule: f.rule,
            severity: f.severity,
            message: f.message,
            ...(requirementId ? { requirementId } : {}),
            ...(f.file ? { file: f.file } : {}),
            ...(f.detail ? { detail: redact(f.detail) } : {}),
        });
    }
    // ---------------------------------------------------- final verification
    async finalVerification() {
        const worked = this.session.requirements.some((r) => r.commits.length > 0);
        if (!worked)
            return;
        this.emit('final', 'Final verification on the finished branch.');
        const limits = this.session.config.limits;
        const runs = [];
        for (const check of this.session.checks) {
            runs.push(await runCheck(check, {
                cwd: this.cwd,
                phase: 'final',
                evidenceDir: this.store.evidenceDir,
                label: `final-r${this.session.reviews.length + 1}`,
                defaultTimeoutSec: limits.checkTimeoutSec,
                keepEnv: this.session.config.keepEnv,
            }));
        }
        this.session.final = runs;
        for (const regression of compareWithBaseline(this.session.baseline, runs)) {
            this.addFinding({
                source: 'regression',
                rule: regression.kind === 'fewer-tests' ? 'fewer-tests' : 'new-failure',
                severity: regression.kind === 'fewer-tests' ? 'medium' : 'high',
                message: `${regression.detail}${regression.newFailures.length > 0 ? ` New failures: ${regression.newFailures.slice(0, 10).join('; ')}.` : ''}`,
            });
        }
        // Later work can break earlier work, so every verified requirement is checked again at the final commit.
        for (const req of this.session.requirements) {
            if (req.status !== 'verified' && req.status !== 'partially_verified')
                continue;
            const failed = [];
            for (const spec of req.verification) {
                if (spec.kind !== 'command' || !spec.command)
                    continue;
                const run = await runCheck({ id: spec.id, name: spec.description, kind: 'custom', command: spec.command }, {
                    cwd: this.cwd,
                    phase: 'final',
                    evidenceDir: this.store.evidenceDir,
                    label: `final-r${this.session.reviews.length + 1}-${req.id}`,
                    defaultTimeoutSec: limits.checkTimeoutSec,
                    keepEnv: this.session.config.keepEnv,
                });
                const evidence = toEvidence(run, spec.id);
                evidence.commit = this.checkpoint;
                evidence.summary = `Final re-check: ${evidence.summary}`;
                req.evidence.push(evidence);
                if (!run.passed)
                    failed.push(spec.command);
            }
            if (failed.length > 0) {
                setStatus(req, 'implemented', `Passed at its own checkpoint but fails on the finished branch: ${failed.join(', ')}.`);
                this.addFinding({
                    source: 'regression',
                    rule: 'requirement-regressed',
                    severity: 'high',
                    requirementId: req.id,
                    message: `${req.id} was verified earlier but its acceptance check fails on the finished branch.`,
                });
            }
        }
        // Whole-branch scans catch anything that only shows up across several checkpoints.
        await git.stageAll(this.cwd);
        const base = this.session.repo.baseCommit;
        const files = await git.changedFiles(this.cwd, base, this.checkpoint);
        const scanned = await git.diffForScan(this.cwd, base, this.checkpoint);
        const branchFindings = scanIntegrity({
            files,
            diff: scanned.text,
            ...(scanned.complete ? {} : { incompleteAt: scanned.limit }),
            packageJson: await this.packageJsonChange(files, base),
        });
        for (const f of branchFindings) {
            const owner = this.session.requirements.find((r) => f.file && r.changedFiles.includes(f.file));
            const known = this.session.findings.some((x) => x.rule === f.rule && x.file === f.file && (f.rule !== DIFF_INCOMPLETE || x.resolution === 'open'));
            if (!known)
                this.recordDiffFinding(f, owner?.id);
        }
        if (!scanned.complete) {
            for (const req of this.session.requirements) {
                if (req.status === 'verified') {
                    setStatus(req, 'partially_verified', `The finished branch's diff was too large for the integrity scan to read completely (over ${scanned.limit.toLocaleString('en-US')} characters), so a weakened test in the unread part cannot be ruled out.`);
                }
            }
        }
        for (const finding of this.session.findings) {
            if (finding.resolution !== 'open' || !isBlocking(finding) || !finding.file)
                continue;
            for (const req of this.session.requirements) {
                if (req.status === 'verified' && req.changedFiles.includes(finding.file)) {
                    setStatus(req, 'partially_verified', `An unresolved finding affects its files: ${finding.message}`);
                }
            }
        }
        this.save();
    }
    // --------------------------------------------------------- review
    async independentReview() {
        if (!this.session.config.review.enabled)
            return;
        for (let round = this.session.reviews.length + 1; round <= 2; round++) {
            const candidates = this.session.requirements.filter((r) => (r.status === 'verified' || r.status === 'partially_verified') && r.commits.length > 0 && !this.reviewedAtHead(r));
            if (candidates.length === 0)
                return;
            if (this.store.stopRequested() || this.remainingMs() <= 0) {
                this.session.planNotes.push('Independent review did not run: the session ran out of time.');
                return;
            }
            this.emit('review', `Independent review of ${candidates.length} requirement${candidates.length === 1 ? '' : 's'} in a separate context.`);
            const diff = await git.fullDiff(this.cwd, this.session.repo.baseCommit, this.checkpoint);
            const result = await this.provider.review(this.providerContext(Math.max(60_000, Math.min(this.session.config.limits.attemptTimeoutSec * 1000, this.remainingMs()))), {
                requirements: candidates,
                diff: redact(diff).slice(0, 200_000),
                baseCommit: this.session.repo.baseCommit,
            });
            this.session.usage.providerCalls++;
            await this.restoreHead();
            if ((await git.status(this.cwd)).length > 0) {
                await this.shelve(`reviewer-changes-${round}`);
                this.addFinding({ source: 'engine', rule: 'reviewer-modified-files', severity: 'low', message: 'The reviewer changed files; those changes were discarded.', resolution: 'reverted' });
            }
            if (!result.ok) {
                if (result.kind === 'usage_limit')
                    this.session.usage.usageLimitHits++;
                this.session.planNotes.push(`Independent review did not run (${result.kind.replace('_', ' ')}): ${redact(result.message).slice(0, 200)}`);
                this.emit('review', 'Independent review could not run; the report says so.');
                return;
            }
            this.session.usage.reportedCostUsd += result.costUsd ?? 0;
            const verdicts = result.verdicts.filter((v) => candidates.some((c) => c.id === v.requirementId));
            this.session.reviews.push({ at: nowIso(), simulated: this.provider.simulated, verdicts, notes: result.notes.map((n) => redact(n).slice(0, 500)), round });
            const rejected = [];
            for (const verdict of verdicts) {
                const req = candidates.find((c) => c.id === verdict.requirementId);
                const reason = redact(verdict.reason).slice(0, 600);
                req.evidence.push({
                    at: nowIso(),
                    kind: 'review',
                    passed: verdict.verdict === 'approve',
                    summary: `Independent review (${verdict.verdict}): ${reason}`,
                    ...(req.commits.length > 0 ? { commit: req.commits[req.commits.length - 1] } : {}),
                });
                if (verdict.verdict === 'reject')
                    rejected.push({ req, reason });
                else if (verdict.verdict === 'uncertain') {
                    this.addFinding({ source: 'review', rule: 'review-uncertain', severity: 'medium', requirementId: req.id, message: `The reviewer could not confirm ${req.id}: ${reason}` });
                }
            }
            this.save();
            if (rejected.length === 0) {
                this.emit('review', 'Independent review raised no objections.');
                return;
            }
            for (const [index, { req, reason }] of rejected.entries()) {
                this.emit('review_rejected', `${req.id}: the reviewer disagrees that this is complete: ${reason}`, req.id);
                let corrected = false;
                if (round === 1 && !this.store.stopRequested() && this.remainingMs() > this.session.config.limits.reserveMinutes * 60_000) {
                    const before = req.status;
                    try {
                        corrected = await this.processRequirement(req, 'correct', 1, [
                            `An independent reviewer rejected this requirement as incomplete: ${reason}`,
                            'Address exactly that. Do not weaken any check.',
                        ]);
                    }
                    catch (err) {
                        // A pause during the correction must not reopen work that is already checkpointed, nor hide the rejection.
                        if (req.status !== before)
                            setStatus(req, before, 'The correction attempt was interrupted; the earlier checkpoint was kept.');
                        for (const rest of rejected.slice(index))
                            this.keepRejected(rest.req, rest.reason);
                        this.save();
                        throw err;
                    }
                    if (!corrected && req.status !== before)
                        setStatus(req, before, 'The correction attempt did not pass verification; the earlier checkpoint was kept.');
                }
                if (!corrected) {
                    this.keepRejected(req, reason);
                }
                else {
                    this.addFinding({
                        source: 'review',
                        rule: 'review-rejected',
                        severity: 'high',
                        requirementId: req.id,
                        message: `The independent reviewer rejected ${req.id}: ${reason}`,
                        resolution: 'corrected',
                    });
                }
                this.save();
            }
            if (round === 1 && this.session.requirements.some((r) => r.commits.length > 0 && !this.reviewedAtHead(r) && (r.status === 'verified' || r.status === 'partially_verified'))) {
                await this.finalVerification();
            }
        }
    }
    /** Record that a reviewer's rejection stands: the requirement is no longer fully verified. */
    keepRejected(req, reason) {
        if (req.status === 'verified')
            setStatus(req, 'partially_verified', `Automated checks pass, but the independent reviewer disagrees: ${reason}`);
        this.addFinding({ source: 'review', rule: 'review-rejected', severity: 'high', requirementId: req.id, message: `The independent reviewer does not accept ${req.id} as complete: ${reason}` });
    }
    /** Say so when a verified requirement's newest commit was never seen by the independent reviewer. */
    noteUnreviewed() {
        if (!this.session.config.review.enabled)
            return;
        const unreviewed = this.session.requirements.filter((r) => r.status === 'verified' && r.commits.length > 0 && !this.reviewedAtHead(r));
        if (unreviewed.length === 0)
            return;
        const note = `The independent review did not cover the latest commit of ${unreviewed.map((r) => r.id).join(', ')}. Their checks passed, but no reviewer has looked at that change.`;
        if (!this.session.planNotes.includes(note))
            this.session.planNotes.push(note);
    }
    /** True when the requirement's newest commit has already been looked at by a reviewer. */
    reviewedAtHead(req) {
        const lastCommit = req.commits[req.commits.length - 1];
        const lastReview = [...req.evidence].reverse().find((e) => e.kind === 'review');
        return lastReview !== undefined && lastReview.commit === lastCommit;
    }
    // ---------------------------------------------------------------- finish
    async finish() {
        this.session.status = 'completed';
        this.session.finishedAt = nowIso();
        this.emit('finished', 'Session finished.');
    }
    /** Prove (or disprove) that the user's own checkout is as they left it. */
    async checkOriginalCheckout() {
        try {
            const root = this.session.repo.root;
            const head = await git.headCommit(root);
            const branch = await git.currentBranch(root);
            const dirty = await git.dirtyFingerprint(root);
            const changes = [];
            if (branch !== this.session.repo.baseBranch)
                changes.push(`branch is now ${branch} (was ${this.session.repo.baseBranch})`);
            if (head !== this.session.repo.baseCommit)
                changes.push('HEAD moved');
            if (dirty.fingerprint !== this.session.repo.dirtyFingerprint)
                changes.push('uncommitted files differ');
            this.session.originalCheckout =
                changes.length === 0
                    ? {
                        untouched: true,
                        detail: `Branch ${branch}, commit ${head?.slice(0, 8)}, and ${this.session.repo.dirtyFiles.length} uncommitted file${this.session.repo.dirtyFiles.length === 1 ? '' : 's'} are exactly as they were when the session started.`,
                    }
                    : {
                        untouched: false,
                        detail: `Your checkout changed while the session ran (${changes.join(', ')}). CodeByMorning only writes inside its worktree and state directory, so this was most likely you or another tool.`,
                    };
        }
        catch (err) {
            this.session.originalCheckout = { untouched: false, detail: `Could not compare the checkout: ${err.message}` };
        }
    }
}
/** A saved patch, marked as unusable when it was too large to keep whole. */
function patchText(result) {
    if (!result.stdoutTruncated)
        return result.stdout;
    return `# This patch was too large to save in full: its middle is left out, so it cannot be applied as it stands.\n${result.stdout}`;
}
function describeRun(run) {
    if (run.unavailable)
        return `${run.name}: could not run (${run.unavailable})`;
    if (run.timedOut)
        return `${run.name}: timed out`;
    if (run.tests)
        return `${run.name}: ${run.tests.passed} passed, ${run.tests.failed} failed${run.tests.skipped ? `, ${run.tests.skipped} skipped` : ''}`;
    return `${run.name}: ${run.passed ? 'passed' : `exit ${run.exitCode}`}`;
}
function toEvidence(run, verificationId) {
    return {
        at: run.at,
        kind: 'command',
        passed: run.passed,
        summary: describeRun(run),
        command: run.command,
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        ...(verificationId ? { verificationId } : {}),
        ...(run.logFile ? { logFile: run.logFile } : {}),
    };
}
function statusPhrase(status) {
    return status.replace('_', ' ');
}
function commitMessage(req, attempt) {
    const verb = attempt.purpose === 'correct' ? 'Correct' : 'Implement';
    return `${verb} ${req.id}: ${req.title}\n\nCodeByMorning checkpoint. Verified by the engine before committing.\n\nCBM-Requirement: ${req.id}\nCBM-Attempt: ${attempt.number}\n`;
}
export { describeRun };
