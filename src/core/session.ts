import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readdirSync, rmSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { ensureDir, packageVersion, readChecked, shortId, writeChecked } from '../util/fs.js';
import { isProcessAlive } from '../util/proc.js';
import { redact } from '../util/redact.js';
import { nowIso } from '../util/time.js';
import { STATE_DIR } from './config.js';
import { type Config, type RepoSnapshot, SCHEMA_VERSION, type Session, type SessionEvent } from './types.js';

export class SessionError extends Error {}

export function sessionsDir(repoRoot: string): string {
  return join(repoRoot, STATE_DIR, 'sessions');
}

export function sessionDir(repoRoot: string, id: string): string {
  return join(sessionsDir(repoRoot), id);
}

export function slugify(text: string, max = 28): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return slug || 'session';
}

export function newSessionId(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${stamp}-${shortId(2)}`;
}

export interface CreateSessionInput {
  request: string;
  mode: Session['mode'];
  repo: RepoSnapshot;
  config: Config;
  provider: Session['provider'];
  deadline?: Date;
}

export function createSession(input: CreateSessionInput): Session {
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

/** Reads and writes one session's files. All writes are atomic. */
export class SessionStore {
  readonly dir: string;
  private lockHeld = false;

  constructor(
    readonly repoRoot: string,
    readonly id: string,
  ) {
    this.dir = sessionDir(repoRoot, id);
  }

  get stateFile(): string {
    return join(this.dir, 'session.json');
  }
  get eventsFile(): string {
    return join(this.dir, 'events.jsonl');
  }
  get evidenceDir(): string {
    return join(this.dir, 'evidence');
  }
  get reportDir(): string {
    return join(this.dir, 'report');
  }
  get lockFile(): string {
    return join(this.dir, 'lock.json');
  }
  get stopFile(): string {
    return join(this.dir, 'STOP');
  }

  save(session: Session): void {
    session.updatedAt = nowIso();
    ensureDir(this.dir);
    writeChecked(this.stateFile, session);
  }

  load(): { session: Session; recovered: boolean } {
    const read = readChecked<Session>(this.stateFile);
    if (!read) {
      throw new SessionError(
        `Session ${this.id} cannot be read: session.json and its backup are missing or damaged. The work itself is safe on its branch; see events.jsonl in ${this.dir} for what happened.`,
      );
    }
    if (read.data.schemaVersion > SCHEMA_VERSION) {
      throw new SessionError(`Session ${this.id} was written by a newer CodeByMorning (state format ${read.data.schemaVersion}). Update before resuming it.`);
    }
    return { session: read.data, recovered: read.recovered };
  }

  event(type: string, message: string, extra: Partial<Pick<SessionEvent, 'requirementId' | 'data'>> = {}): SessionEvent {
    const event: SessionEvent = { at: nowIso(), type, message: redact(message), ...extra };
    ensureDir(this.dir);
    appendFileSync(this.eventsFile, `${JSON.stringify(event)}\n`, 'utf8');
    return event;
  }

  events(): SessionEvent[] {
    if (!existsSync(this.eventsFile)) return [];
    const events: SessionEvent[] = [];
    for (const line of readFileSync(this.eventsFile, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line) as SessionEvent);
      } catch {
        // A torn final line after a crash is skipped.
      }
    }
    return events;
  }

  /** Take the session lock so two engines never drive the same session. */
  acquireLock(): void {
    ensureDir(this.dir);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.lockFile, 'wx');
        writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: nowIso() }));
        closeSync(fd);
        this.lockHeld = true;
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        const holder = this.lockHolder();
        if (holder && holder.host === hostname() && isProcessAlive(holder.pid)) {
          throw new SessionError(`Session ${this.id} is already running (process ${holder.pid}). Use "cbm status" to watch it or "cbm stop" to stop it.`);
        }
        rmSync(this.lockFile, { force: true }); // stale lock from a crashed or killed run
      }
    }
    throw new SessionError(`Could not take the lock for session ${this.id}.`);
  }

  lockHolder(): { pid: number; host: string; at: string } | undefined {
    try {
      return JSON.parse(readFileSync(this.lockFile, 'utf8')) as { pid: number; host: string; at: string };
    } catch {
      return undefined;
    }
  }

  isRunning(): boolean {
    const holder = this.lockHolder();
    return holder !== undefined && holder.host === hostname() && isProcessAlive(holder.pid);
  }

  releaseLock(): void {
    if (this.lockHeld) rmSync(this.lockFile, { force: true });
    this.lockHeld = false;
  }

  requestStop(): void {
    ensureDir(this.dir);
    appendFileSync(this.stopFile, nowIso(), 'utf8');
  }
  stopRequested(): boolean {
    return existsSync(this.stopFile);
  }
  clearStop(): void {
    rmSync(this.stopFile, { force: true });
  }
}

export function listSessionIds(repoRoot: string): string[] {
  const dir = sessionsDir(repoRoot);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .reverse();
}

export function openSession(repoRoot: string, id?: string): SessionStore {
  const ids = listSessionIds(repoRoot);
  if (ids.length === 0) throw new SessionError('No CodeByMorning sessions here yet. Start one with: cbm start "what you want done"');
  if (!id) return new SessionStore(repoRoot, ids[0] as string);
  const matches = ids.filter((candidate) => candidate === id || candidate.startsWith(id) || candidate.endsWith(id));
  if (matches.length === 1) return new SessionStore(repoRoot, matches[0] as string);
  if (matches.length === 0) throw new SessionError(`No session matches "${id}". Run "cbm history" to list them.`);
  throw new SessionError(`"${id}" matches more than one session: ${matches.join(', ')}`);
}
