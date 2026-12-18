import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { devNull } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { scrubEnv } from '../util/env.js';
import { ensureDir, sha256, toPosix } from '../util/fs.js';
import { matchesAny } from '../util/glob.js';
import { type RunResult, run } from '../util/proc.js';

export class GitError extends Error {
  constructor(
    message: string,
    readonly result?: RunResult,
  ) {
    super(message);
  }
}

const IDENTITY_ENV = {
  GIT_AUTHOR_NAME: 'CodeByMorning',
  GIT_AUTHOR_EMAIL: 'codebymorning@localhost',
  GIT_COMMITTER_NAME: 'CodeByMorning',
  GIT_COMMITTER_EMAIL: 'codebymorning@localhost',
};

/** Thrown when a session worktree's `.git` file no longer points at the repository that created it. */
export class WorktreeTamperedError extends GitError {}

/**
 * Settings that would let repository configuration start other programs from an
 * ordinary git command are switched off for every call the engine makes.
 */
const HARDENING = ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`];

/** Git needs the developer's home and PATH, not their credentials: none of the engine's own git calls talk to a remote. */
function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...scrubEnv(process.env), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...extra };
}

/**
 * A linked worktree's `.git` is a one-line file naming its administrative
 * directory inside the main repository. If that file is rewritten to name a
 * directory inside the worktree, git would read configuration an agent could
 * have written. Checked before every command that runs in a worktree.
 */
export function assertGitFileIntact(cwd: string): void {
  const file = join(cwd, '.git');
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(file);
  } catch {
    return;
  }
  if (stat.isDirectory()) return;
  const problem = (why: string) =>
    new WorktreeTamperedError(`The worktree's .git file at ${file} ${why}. It was changed during the session, so git commands there are refused. Review the worktree by hand.`);
  if (!stat.isFile()) throw problem('is not a regular file');
  const target = /^gitdir: (.+?)\r?\n?$/.exec(readFileSync(file, 'utf8'))?.[1];
  if (!target) throw problem('does not name a git directory');
  const gitDir = realPath(isAbsolute(target) ? target : resolve(cwd, target));
  const inside = relative(realPath(cwd), gitDir);
  if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside))) throw problem('points inside the worktree itself');
  if (!existsSync(join(gitDir, 'commondir')) && !existsSync(join(gitDir, 'HEAD'))) throw problem('points at a directory that is not a git directory');
}

/** Refuse to run a state-changing command anywhere but in a linked worktree with an intact `.git` file. */
function assertLinkedWorktree(cwd: string): void {
  assertGitFileIntact(cwd);
  let isFile = false;
  try {
    isFile = lstatSync(join(cwd, '.git')).isFile();
  } catch {
    // Missing: handled below.
  }
  if (!isFile) {
    throw new WorktreeTamperedError(`${cwd} is no longer a git worktree (its .git file is missing), so nothing was changed there. Review the worktree by hand.`);
  }
}

export async function git(cwd: string, args: string[], options: { allowFail?: boolean; input?: string; maxOutputBytes?: number } = {}): Promise<RunResult> {
  assertGitFileIntact(cwd);
  const result = await run('git', [...HARDENING, ...args], {
    cwd,
    timeoutMs: 120_000,
    ...(options.input !== undefined ? { input: options.input } : {}),
    ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
    env: gitEnv(),
  });
  if (result.spawnError) throw new GitError(`git could not be started: ${result.spawnError}`, result);
  if (result.exitCode !== 0 && !options.allowFail) {
    throw new GitError(`git ${args.join(' ')} failed: ${result.stderr.trim() || result.stdout.trim()}`, result);
  }
  return result;
}

/**
 * The canonical form of a path, with symlinks resolved the way git reports them (on macOS the
 * temp directory is a symlink). A path that does not exist yet is resolved through its nearest
 * existing parent, so the same location always compares equal.
 */
export function realPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(realPath(parent), basename(absolute));
  }
}

async function out(cwd: string, args: string[]): Promise<string> {
  return (await git(cwd, args)).stdout.trim();
}

export async function repoRoot(cwd: string): Promise<string | undefined> {
  const result = await git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  return result.exitCode === 0 ? realPath(result.stdout.trim()) : undefined;
}

/** The root of the main checkout, even when called from inside a linked worktree. */
export async function mainRepoRoot(cwd: string): Promise<string | undefined> {
  const result = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { allowFail: true });
  if (result.exitCode !== 0) return undefined;
  const common = realPath(result.stdout.trim());
  return common.endsWith('.git') ? resolve(common, '..') : repoRoot(cwd);
}

export async function currentBranch(cwd: string): Promise<string> {
  const result = await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true });
  return result.exitCode === 0 ? result.stdout.trim() : 'HEAD';
}

export async function headCommit(cwd: string): Promise<string | undefined> {
  const result = await git(cwd, ['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true });
  return result.exitCode === 0 ? result.stdout.trim() : undefined;
}

export interface StatusEntry {
  code: string;
  path: string;
}

export async function status(cwd: string): Promise<StatusEntry[]> {
  const raw = (await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).stdout;
  const parts = raw.split('\0').filter((p) => p.length > 0);
  const entries: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    const code = part.slice(0, 2);
    entries.push({ code, path: part.slice(3) });
    if (code.startsWith('R') || code.startsWith('C')) i++; // skip the rename source
  }
  return entries;
}

/** A digest of the user's uncommitted work, used to prove it was left alone. */
export async function dirtyFingerprint(cwd: string): Promise<{ files: string[]; fingerprint: string }> {
  const entries = (await status(cwd)).filter((e) => !toPosix(e.path).startsWith('.codebymorning/'));
  const pieces: string[] = [];
  for (const entry of entries) {
    const file = join(cwd, entry.path);
    let content = '';
    try {
      if (existsSync(file) && statSync(file).isFile() && statSync(file).size < 5_000_000) {
        content = sha256(readFileSync(file).toString('base64'));
      }
    } catch {
      content = 'unreadable';
    }
    pieces.push(`${entry.code} ${entry.path} ${content}`);
  }
  return { files: entries.map((e) => toPosix(e.path)), fingerprint: sha256(pieces.join('\n')) };
}

export async function branchExists(cwd: string, branch: string): Promise<boolean> {
  return (await git(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true })).exitCode === 0;
}

export async function addWorktree(root: string, path: string, branch: string, base: string): Promise<void> {
  ensureDir(resolve(path, '..'));
  await git(root, ['worktree', 'add', '-b', branch, path, base]);
}

export async function removeWorktree(root: string, path: string): Promise<void> {
  await git(root, ['worktree', 'remove', '--force', path], { allowFail: true });
  await git(root, ['worktree', 'prune'], { allowFail: true });
}

export async function listWorktrees(root: string): Promise<Array<{ path: string; branch?: string }>> {
  const raw = (await git(root, ['worktree', 'list', '--porcelain'])).stdout;
  const result: Array<{ path: string; branch?: string }> = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (!path) continue;
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    result.push({ path: realPath(path.trim()), ...(branch ? { branch: branch.trim() } : {}) });
  }
  return result;
}

/** Stage everything in a worktree so diffs include new files. Only ever used on CBM's own worktree. */
export async function stageAll(cwd: string): Promise<void> {
  assertLinkedWorktree(cwd);
  await git(cwd, ['add', '-A']);
}

export interface ChangedFile {
  path: string;
  status: 'A' | 'M' | 'D' | 'R' | 'T';
  added: number;
  deleted: number;
  oldPath?: string;
  /** Git treats the content as binary, so there are no lines to scan. */
  binary?: boolean;
  /** A .gitattributes rule switches the diff off for this file. It is diffed as text regardless. */
  diffSuppressed?: boolean;
}

/**
 * How much of a diff, in characters, is read for scanning. Output beyond this is not held in
 * memory: the middle is dropped as it streams and the result says it is incomplete.
 */
export const scanLimits = { diffChars: 32_000_000 };

/** Thrown when a listing the scans depend on is too large to read completely. */
export class OutputTooLargeError extends GitError {}

/** Run a git command whose whole output is needed; refuse to return part of it. */
async function complete(cwd: string, args: string[], what: string): Promise<string> {
  const result = await git(cwd, args, { maxOutputBytes: scanLimits.diffChars });
  if (result.stdoutTruncated) {
    throw new OutputTooLargeError(`${what} is longer than the ${scanLimits.diffChars.toLocaleString('en-US')} characters that can be read, so the change cannot be checked completely.`, result);
  }
  return result.stdout;
}

/** Files that differ between `base` and the staged state (or between two commits when `head` is given). */
export async function changedFiles(cwd: string, base: string, head?: string): Promise<ChangedFile[]> {
  const range = head ? [base, head] : ['--cached', base];
  const names = (await complete(cwd, ['diff', '--name-status', '-z', '-M', ...range], 'The list of changed files')).split('\0').filter(Boolean);
  const stats = new Map<string, { added: number; deleted: number; binary?: boolean; diffSuppressed?: boolean }>();
  // Renames are detected the same way in both listings, so a moved file counts only the lines that changed in it.
  const numstat = (await complete(cwd, ['diff', '--numstat', '-z', '-M', ...range], 'The list of changed lines per file')).split('\0');
  for (let i = 0; i < numstat.length; i++) {
    const line = numstat[i];
    if (!line) continue;
    const [a, d, ...rest] = line.split('\t');
    let path = rest.join('\t');
    if (path === '') {
      // A rename record has an empty path field, followed by the old and then the new path.
      i += 2;
      path = numstat[i] ?? '';
    }
    stats.set(path, { added: a === '-' ? 0 : Number(a), deleted: d === '-' ? 0 : Number(d), ...(a === '-' ? { binary: true } : {}) });
  }
  // "Binary" can be the file's content or a .gitattributes rule. A rule must not hide a change from the scans,
  // so such files are counted and later diffed as the text they are.
  const binaryPaths = [...stats].filter(([, s]) => s.binary).map(([path]) => path);
  if (binaryPaths.length > 0) {
    const attrs = (await git(cwd, ['check-attr', '-z', 'diff', '--', ...binaryPaths], { allowFail: true })).stdout.split('\0');
    for (let i = 0; i + 2 < attrs.length; i += 3) {
      const entry = stats.get(attrs[i] as string);
      if (!entry || attrs[i + 2] !== 'unset') continue;
      const patch = (
        await git(cwd, ['diff', '--text', '--no-textconv', '--no-renames', '-U0', ...range, '--', attrs[i] as string], { allowFail: true, maxOutputBytes: scanLimits.diffChars })
      ).stdout.split('\n');
      const body = patch.slice(patch.findIndex((line) => line.startsWith('@@')));
      const count = (sign: string) => (body[0]?.startsWith('@@') ? body.filter((line) => line.startsWith(sign)).length : 0);
      stats.set(attrs[i] as string, { added: count('+'), deleted: count('-'), diffSuppressed: true });
    }
  }
  const files: ChangedFile[] = [];
  for (let i = 0; i < names.length; i++) {
    const code = (names[i] as string)[0] as string;
    if (code === 'R' || code === 'C') {
      const oldPath = names[++i] as string;
      const path = names[++i] as string;
      const s = stats.get(path) ?? { added: 0, deleted: 0 };
      files.push({ path: toPosix(path), status: 'R', oldPath: toPosix(oldPath), ...s });
    } else {
      const path = names[++i] as string;
      const s = stats.get(path) ?? { added: 0, deleted: 0 };
      files.push({ path: toPosix(path), status: (['A', 'M', 'D', 'T'].includes(code) ? code : 'M') as ChangedFile['status'], ...s });
    }
  }
  return files;
}

export interface ScanDiff {
  /** Whole file sections of the diff. When `complete` is false, the sections that did not fit are missing. */
  text: string;
  /** False when the diff was longer than `scanLimits.diffChars`, so part of it was never read. */
  complete: boolean;
  /** The limit that applied, in characters. */
  limit: number;
}

/**
 * The `-U0` diff the integrity scans read. A diff longer than the limit is cut while it streams; what
 * is returned then holds only file sections that were read whole, and `complete` is false so the
 * caller can say the scan did not cover everything instead of reporting a clean result.
 */
export async function diffForScan(cwd: string, base: string, head?: string, paths: string[] = []): Promise<ScanDiff> {
  const range = head ? [base, head] : ['--cached', base];
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--text', '-U0', '--no-renames', ...range];
  if (paths.length > 0) args.push('--', ...paths);
  const limit = scanLimits.diffChars;
  const result = await git(cwd, args, { maxOutputBytes: limit });
  if (!result.stdoutTruncated || !result.stdoutParts) return { text: result.stdout, complete: true, limit };
  const { head: start, tail: end } = result.stdoutParts;
  const lastHeader = start.lastIndexOf('\ndiff --git ');
  const firstHeader = end.startsWith('diff --git ') ? 0 : end.indexOf('\ndiff --git ');
  const text = (lastHeader === -1 ? '' : start.slice(0, lastHeader + 1)) + (firstHeader === -1 ? '' : end.slice(firstHeader === 0 ? 0 : firstHeader + 1));
  return { text, complete: false, limit };
}

/** The `-U0` diff as text. Throws `OutputTooLargeError` rather than return part of a diff that is too long to read. */
export async function diffText(cwd: string, base: string, head?: string, paths: string[] = []): Promise<string> {
  const scanned = await diffForScan(cwd, base, head, paths);
  if (!scanned.complete) throw new OutputTooLargeError(`The diff is longer than the ${scanned.limit.toLocaleString('en-US')} characters that can be read.`);
  return scanned.text;
}

export async function fullDiff(cwd: string, base: string, head: string, paths: string[] = []): Promise<string> {
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--text', base, head];
  if (paths.length > 0) args.push('--', ...paths);
  return withoutBinaryContent((await git(cwd, args)).stdout);
}

/**
 * Diffs are always produced as text so that no attribute can hide a change. For a
 * file that really is binary that would be pages of noise, so its body is replaced by one line.
 */
function withoutBinaryContent(diff: string): string {
  if (!diff.includes('\0')) return diff;
  return diff
    .split(/^(?=diff --git )/m)
    .map((section) => {
      if (!section.includes('\0')) return section;
      const body = section.search(/^@@ /m);
      return `${body === -1 ? section.slice(0, section.indexOf('\0')) : section.slice(0, body)}Binary content changed (not shown).\n`;
    })
    .join('');
}

export async function showFile(cwd: string, ref: string, path: string): Promise<string | undefined> {
  const result = await git(cwd, ['show', `${ref}:${toPosix(path)}`], { allowFail: true });
  return result.exitCode === 0 ? result.stdout : undefined;
}

/** Commit the staged state. Returns the new commit, or undefined when there was nothing to commit. */
export async function commitStaged(cwd: string, message: string): Promise<string | undefined> {
  const staged = await git(cwd, ['diff', '--cached', '--quiet'], { allowFail: true });
  if (staged.exitCode === 0) return undefined;
  assertLinkedWorktree(cwd);
  const result = await run('git', [...HARDENING, 'commit', '--no-verify', '--no-gpg-sign', '-q', '-F', '-'], {
    cwd,
    input: message,
    env: gitEnv((await hasIdentity(cwd)) ? {} : IDENTITY_ENV),
  });
  if (result.exitCode !== 0) throw new GitError(`git commit failed: ${result.stderr.trim()}`, result);
  return headCommit(cwd);
}

async function hasIdentity(cwd: string): Promise<boolean> {
  const name = await git(cwd, ['config', 'user.name'], { allowFail: true });
  const email = await git(cwd, ['config', 'user.email'], { allowFail: true });
  return name.exitCode === 0 && email.exitCode === 0 && name.stdout.trim() !== '' && email.stdout.trim() !== '';
}

/** Throw away everything not committed in a CBM worktree, returning it to `commit`. */
export async function resetHard(cwd: string, commit: string): Promise<void> {
  assertLinkedWorktree(cwd);
  await git(cwd, ['reset', '-q', '--hard', commit]);
  await git(cwd, ['clean', '-fdq']);
}

/** Restore specific paths to their state at `commit` (deleting them if they did not exist there). */
export async function restorePaths(cwd: string, commit: string, paths: string[]): Promise<void> {
  assertLinkedWorktree(cwd);
  for (const path of paths) {
    const existed = (await git(cwd, ['cat-file', '-e', `${commit}:${path}`], { allowFail: true })).exitCode === 0;
    if (existed) {
      await git(cwd, ['checkout', '-q', commit, '--', path]);
    } else {
      await git(cwd, ['rm', '-q', '-f', '--cached', '--ignore-unmatch', '--', path], { allowFail: true });
      rmSync(join(cwd, path), { force: true });
    }
  }
}

/**
 * Directories that tools fill with generated output. Git ignores them, they come and go with every
 * build, and nothing in them is committed, so a new entry there is expected rather than suspicious.
 */
const GENERATED = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/out/**',
  '**/.build/**',
  '**/target/**',
  '**/bin/**',
  '**/obj/**',
  '**/coverage/**',
  '**/__pycache__/**',
  '**/.pytest_cache/**',
  '**/.mypy_cache/**',
  '**/.ruff_cache/**',
  '**/.tox/**',
  '**/.venv/**',
  '**/venv/**',
  '**/*.egg-info/**',
  '**/.next/**',
  '**/.nuxt/**',
  '**/.turbo/**',
  '**/.cache/**',
  '**/.gradle/**',
  '**/TestResults/**',
  '**/.vs/**',
  '*.tsbuildinfo',
  '*.pyc',
  '*.log',
  '.coverage',
  '.DS_Store',
  'Thumbs.db',
];

/**
 * Files and directories in a worktree that git ignores. A fully ignored directory is listed once,
 * with a trailing slash, so this stays cheap however large the directory is.
 */
export async function ignoredEntries(cwd: string): Promise<string[]> {
  const raw = (await git(cwd, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).stdout;
  return raw.split('\0').filter(Boolean).map(toPosix);
}

/**
 * Remove ignored files that appeared since `before` was recorded and are not ordinary generated
 * output. Ignored files never show up in a diff, so nothing else would notice them: an `.env` that
 * changes how tests behave, for instance. Returns what was removed.
 */
export async function removeNewIgnored(cwd: string, before: readonly string[], protectedPaths: readonly string[]): Promise<Array<{ path: string; protectedBy?: string }>> {
  assertLinkedWorktree(cwd);
  const known = new Set(before);
  const removed: Array<{ path: string; protectedBy?: string }> = [];
  for (const entry of await ignoredEntries(cwd)) {
    if (known.has(entry)) continue;
    const probe = entry.endsWith('/') ? `${entry}x` : entry;
    const protectedBy = matchesAny(probe, protectedPaths) ?? matchesAny(entry.replace(/\/$/, ''), protectedPaths);
    const dependencyOrOutput = matchesAny(probe, GENERATED) !== undefined;
    // New dependency and build directories are left alone even though dependency directories are protected
    // from direct edits: installing and building are what checks do.
    if (dependencyOrOutput) continue;
    rmSync(join(cwd, entry), { recursive: true, force: true });
    removed.push({ path: entry, ...(protectedBy ? { protectedBy } : {}) });
  }
  return removed;
}

export async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  return (await git(cwd, ['merge-base', '--is-ancestor', ancestor, descendant], { allowFail: true })).exitCode === 0;
}

export async function logOneline(cwd: string, base: string, head: string): Promise<Array<{ commit: string; subject: string }>> {
  const raw = await out(cwd, ['log', '--reverse', '--format=%H%x09%s', `${base}..${head}`]);
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [commit, ...rest] = line.split('\t');
      return { commit: commit as string, subject: rest.join('\t') };
    });
}

export async function deleteBranch(root: string, branch: string): Promise<void> {
  await git(root, ['branch', '-D', branch], { allowFail: true });
}

/** Keep CBM's state out of `git status` without touching the user's .gitignore. */
export async function excludeLocally(root: string, patterns: string[]): Promise<void> {
  const raw = (await git(root, ['rev-parse', '--git-path', 'info/exclude'])).stdout.trim();
  const file = isAbsolute(raw) ? raw : join(root, raw);
  ensureDir(resolve(file, '..'));
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const missing = patterns.filter((p) => !current.split(/\r?\n/).includes(p));
  if (missing.length > 0) appendFileSync(file, `${current.endsWith('\n') || current === '' ? '' : '\n'}${missing.join('\n')}\n`);
}

export async function gitVersion(): Promise<string | undefined> {
  const result = await run('git', ['--version']);
  return result.exitCode === 0 ? result.stdout.trim().replace(/^git version /, '') : undefined;
}
