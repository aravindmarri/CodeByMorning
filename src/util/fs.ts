import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function shortId(bytes = 3): string {
  return randomBytes(bytes).toString('hex');
}

/** Write a file by writing a sibling temp file and renaming it over the target. */
export function atomicWrite(file: string, content: string): void {
  ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.${shortId()}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  try {
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

interface Envelope {
  checksum: string;
  data: unknown;
}

/**
 * Persist JSON with a checksum. The previous good copy is kept as `<file>.bak`
 * so a torn or hand-damaged file can be recovered from.
 */
export function writeChecked(file: string, data: unknown): void {
  const body = JSON.stringify(data, null, 2);
  const envelope = `{\n"checksum": "${sha256(body)}",\n"data": ${body}\n}\n`;
  if (existsSync(file)) {
    try {
      const current = readFileSync(file, 'utf8');
      if (parseChecked(current) !== undefined) atomicWrite(`${file}.bak`, current);
    } catch {
      // An unreadable current file is simply not promoted to the backup.
    }
  }
  atomicWrite(file, envelope);
}

function parseChecked(text: string): unknown | undefined {
  try {
    const env = JSON.parse(text) as Envelope;
    if (typeof env !== 'object' || env === null || typeof env.checksum !== 'string') return undefined;
    if (sha256(JSON.stringify(env.data, null, 2)) !== env.checksum) return undefined;
    return env.data;
  } catch {
    return undefined;
  }
}

export interface CheckedRead<T> {
  data: T;
  /** True when the primary file was missing or corrupt and the backup was used. */
  recovered: boolean;
}

export function readChecked<T>(file: string): CheckedRead<T> | undefined {
  for (const [candidate, recovered] of [
    [file, false],
    [`${file}.bak`, true],
  ] as const) {
    if (!existsSync(candidate)) continue;
    const data = parseChecked(readFileSync(candidate, 'utf8'));
    if (data !== undefined) return { data: data as T, recovered };
  }
  return undefined;
}

export function readJsonIfExists<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** Root of the installed package (the directory holding package.json). */
export function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        if ((JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name === 'codebymorning') return dir;
      } catch {
        // keep walking
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Could not locate the codebymorning package root.');
}

export function packageVersion(): string {
  return (JSON.parse(readFileSync(join(packageRoot(), 'package.json'), 'utf8')) as { version: string }).version;
}

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}
