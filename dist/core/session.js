import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { ensureDir, packageVersion, readChecked, shortId, writeChecked } from '../util/fs.js';
import { isProcessAlive } from '../util/proc.js';
import { redact } from '../util/redact.js';
import { nowIso } from '../util/time.js';
import { STATE_DIR } from './config.js';
import { SCHEMA_VERSION } from './types.js';
export class SessionError extends Error {
}
export function sessionsDir(repoRoot) {
    return join(repoRoot, STATE_DIR, 'sessions');
}
export function sessionDir(repoRoot, id) {
    return join(sessionsDir(repoRoot), id);
}
export function slugify(text, max = 28) {
    const slug = text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, max)
        .replace(/-+$/g, '');
    return slug || 'session';
}
export function newSessionId(now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `${stamp}-${shortId(2)}`;
}
export function createSession(input) {
    const now = nowIso();
    return {
        schemaVersion: SCHEMA_VERSION,
        id: newSessionId(),
        createdAt: now,
        updatedAt: now,
        request: input.request,
        mode: input.mode,
        status: 'planned',
        repo: input.repo,
        ...(input.deadline ? { deadline: input.deadline.toISOString() } : {}),
        config: input.config,
        stack: [],
        checks: [],
        baseline: [],
        final: [],
        requirements: [],
        attempts: [],
        findings: [],
        reviews: [],
        provider: input.provider,
        usage: { providerCalls: 0, reportedCostUsd: 0, usageLimitHits: 0 },
        segments: [],
        planNotes: [],
        resumeCount: 0,
        toolVersion: packageVersion(),
    };
}
/**
 * End any segment a dead engine left open. A run that is killed cannot record when it stopped,
 * so the last time it saved the session stands in for that moment; otherwise the time since
 * would keep counting as work.
 */
export function closeOpenSegments(session) {
    let changed = false;
    for (const segment of session.segments ?? []) {
        if (segment.end)
            continue;
        const start = Date.parse(segment.start);
        const saved = Date.parse(session.updatedAt);
        segment.end = new Date(Number.isFinite(saved) && saved > start ? saved : start).toISOString();
        changed = true;
    }
    return changed;
}
/** A half-written lock (created but not yet filled in) is left alone for this long before it counts as abandoned. */
const UNREADABLE_LOCK_GRACE_MS = 5_000;
/** Reads and writes one session's files. All writes are atomic. */
export class SessionStore {
    repoRoot;
    id;
    dir;
    lockHeld = false;
    constructor(repoRoot, id) {
        this.repoRoot = repoRoot;
        this.id = id;
        this.dir = sessionDir(repoRoot, id);
    }
    get stateFile() {
        return join(this.dir, 'session.json');
    }
    get eventsFile() {
        return join(this.dir, 'events.jsonl');
    }
    get evidenceDir() {
        return join(this.dir, 'evidence');
    }
    get reportDir() {
        return join(this.dir, 'report');
    }
    get lockFile() {
        return join(this.dir, 'lock.json');
    }
    get stopFile() {
        return join(this.dir, 'STOP');
    }
    save(session) {
        session.updatedAt = nowIso();
        ensureDir(this.dir);
        writeChecked(this.stateFile, session);
    }
    load() {
        const read = readChecked(this.stateFile);
        if (!read) {
            throw new SessionError(`Session ${this.id} cannot be read: session.json and its backup are missing or damaged. The work itself is safe on its branch; see events.jsonl in ${this.dir} for what happened.`);
        }
        if (read.data.schemaVersion > SCHEMA_VERSION) {
            throw new SessionError(`Session ${this.id} was written by a newer CodeByMorning (state format ${read.data.schemaVersion}). Update before resuming it.`);
        }
        // Only an engine that is running may have an open segment. When this process holds the lock,
        // or nobody does, an open segment is left over from a run that died.
        if (this.lockHeld || !this.isRunning())
            closeOpenSegments(read.data);
        return { session: read.data, recovered: read.recovered };
    }
    event(type, message, extra = {}) {
        const event = { at: nowIso(), type, message: redact(message), ...extra };
        ensureDir(this.dir);
        appendFileSync(this.eventsFile, `${JSON.stringify(event)}\n`, 'utf8');
        return event;
    }
    events() {
        if (!existsSync(this.eventsFile))
            return [];
        const events = [];
        for (const line of readFileSync(this.eventsFile, 'utf8').split('\n')) {
            if (!line.trim())
                continue;
            try {
                events.push(JSON.parse(line));
            }
            catch {
                // A torn final line after a crash is skipped.
            }
        }
        return events;
    }
    /** Take the session lock so two engines never drive the same session. */
    acquireLock() {
        ensureDir(this.dir);
        // A stop request can only be meant for a running engine. Dropping a leftover one here, before the
        // lock exists, means a request made at any point after this engine starts is never lost.
        if (!this.isRunning())
            this.clearStop();
        for (let attempt = 0; attempt < 4; attempt++) {
            try {
                const fd = openSync(this.lockFile, 'wx');
                writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: nowIso() }));
                closeSync(fd);
                this.lockHeld = true;
                return;
            }
            catch (err) {
                if (err.code !== 'EEXIST')
                    throw err;
                const holder = this.lockHolder();
                if (holder && holder.host === hostname() && isProcessAlive(holder.pid)) {
                    throw new SessionError(`Session ${this.id} is already running (process ${holder.pid}). Use "cbm status" to watch it or "cbm stop" to stop it.`);
                }
                this.removeStaleLock();
            }
        }
        throw new SessionError(`Could not take the lock for session ${this.id}.`);
    }
    /**
     * Remove a lock left by a crashed or killed run. Only one process at a time may do this, and it
     * looks at the lock again once it has that right: a lock file is only ever created when none
     * exists, so the one examined here cannot have been replaced by a live engine's in the meantime.
     */
    removeStaleLock() {
        const guard = `${this.lockFile}.takeover`;
        let fd;
        try {
            fd = openSync(guard, 'wx');
        }
        catch (err) {
            if (err.code !== 'EEXIST')
                throw err;
            // Another process is clearing the lock right now. A guard left behind by a crash is dropped.
            if (ageMs(guard) > UNREADABLE_LOCK_GRACE_MS)
                rmSync(guard, { force: true });
            return;
        }
        try {
            closeSync(fd);
            if (!existsSync(this.lockFile))
                return;
            const holder = this.lockHolder();
            const live = holder !== undefined && holder.host === hostname() && isProcessAlive(holder.pid);
            const beingWritten = holder === undefined && ageMs(this.lockFile) <= UNREADABLE_LOCK_GRACE_MS;
            if (!live && !beingWritten)
                rmSync(this.lockFile, { force: true });
        }
        finally {
            rmSync(guard, { force: true });
        }
    }
    lockHolder() {
        try {
            return JSON.parse(readFileSync(this.lockFile, 'utf8'));
        }
        catch {
            return undefined;
        }
    }
    isRunning() {
        const holder = this.lockHolder();
        return holder !== undefined && holder.host === hostname() && isProcessAlive(holder.pid);
    }
    releaseLock() {
        if (this.lockHeld)
            rmSync(this.lockFile, { force: true });
        this.lockHeld = false;
    }
    requestStop() {
        ensureDir(this.dir);
        appendFileSync(this.stopFile, nowIso(), 'utf8');
    }
    stopRequested() {
        return existsSync(this.stopFile);
    }
    clearStop() {
        rmSync(this.stopFile, { force: true });
    }
}
function ageMs(file) {
    try {
        return Date.now() - statSync(file).mtimeMs;
    }
    catch {
        return 0;
    }
}
export function listSessionIds(repoRoot) {
    const dir = sessionsDir(repoRoot);
    if (!existsSync(dir))
        return [];
    return readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
        .reverse();
}
export function openSession(repoRoot, id) {
    const ids = listSessionIds(repoRoot);
    if (ids.length === 0)
        throw new SessionError('No CodeByMorning sessions here yet. Start one with: cbm start "what you want done"');
    if (!id)
        return new SessionStore(repoRoot, ids[0]);
    const matches = ids.filter((candidate) => candidate === id || candidate.startsWith(id) || candidate.endsWith(id));
    if (matches.length === 1)
        return new SessionStore(repoRoot, matches[0]);
    if (matches.length === 0)
        throw new SessionError(`No session matches "${id}". Run "cbm history" to list them.`);
    throw new SessionError(`"${id}" matches more than one session: ${matches.join(', ')}`);
}
