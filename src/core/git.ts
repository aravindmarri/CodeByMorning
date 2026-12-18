import { appendFileSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { ensureDir, sha256, toPosix } from '../util/fs.js';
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

export async function git(cwd: string, args: string[], options: { allowFail?: boolean; input?: string } = {}): Promise<RunResult> {
  const result = await run('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    timeoutMs: 120_000,
    ...(options.input !== undefined ? { input: options.input } : {}),
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  });
  if (result.spawnError) throw new GitError(`git could not be started: ${result.spawnError}`, result);
  if (result.exitCode !== 0 && !options.allowFail) {
    throw new GitError(`git ${args.join(' ')} failed: ${result.stderr.trim() || result.stdout.trim()}`, result);
  }
  return result;
}

async function out(cwd: string, args: string[]): Promise<string> {
  return (await git(cwd, args)).stdout.trim();
}

export async function repoRoot(cwd: string): Promise<string | undefined> {
  const result = await git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  return result.exitCode === 0 ? resolve(result.stdout.trim()) : undefined;
}

/** The root of the main checkout, even when called from inside a linked worktree. */
export async function mainRepoRoot(cwd: string): Promise<string | undefined> {
  const result = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { allowFail: true });
  if (result.exitCode !== 0) return undefined;
  const common = resolve(result.stdout.trim());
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
    result.push({ path: resolve(path.trim()), ...(branch ? { branch: branch.trim() } : {}) });
  }
  return result;
}

/** Stage everything in a worktree so diffs include new files. Only ever used on CBM's own worktree. */
export async function stageAll(cwd: string): Promise<void> {
  await git(cwd, ['add', '-A']);
}

export interface ChangedFile {
  path: string;
  status: 'A' | 'M' | 'D' | 'R' | 'T';
  added: number;
  deleted: number;
  oldPath?: string;
}

/** Files that differ between `base` and the staged state (or between two commits when `head` is given). */
export async function changedFiles(cwd: string, base: string, head?: string): Promise<ChangedFile[]> {
  const range = head ? [base, head] : ['--cached', base];
  const names = (await git(cwd, ['diff', '--name-status', '-z', '-M', ...range])).stdout.split('\0').filter(Boolean);
  const stats = new Map<string, { added: number; deleted: number }>();
  const numstat = (await git(cwd, ['diff', '--numstat', '-z', '--no-renames', ...range])).stdout.split('\0').filter(Boolean);
  for (const line of numstat) {
    const [a, d, ...rest] = line.split('\t');
    stats.set(rest.join('\t'), { added: a === '-' ? 0 : Number(a), deleted: d === '-' ? 0 : Number(d) });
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

export async function diffText(cwd: string, base: string, head?: string, paths: string[] = []): Promise<string> {
  const range = head ? [base, head] : ['--cached', base];
  const args = ['diff', '--no-color', '--no-ext-diff', '-U0', '--no-renames', ...range];
  if (paths.length > 0) args.push('--', ...paths);
  return (await git(cwd, args)).stdout;
}

export async function fullDiff(cwd: string, base: string, head: string, paths: string[] = []): Promise<string> {
  const args = ['diff', '--no-color', '--no-ext-diff', base, head];
  if (paths.length > 0) args.push('--', ...paths);
  return (await git(cwd, args)).stdout;
}

export async function showFile(cwd: string, ref: string, path: string): Promise<string | undefined> {
  const result = await git(cwd, ['show', `${ref}:${toPosix(path)}`], { allowFail: true });
  return result.exitCode === 0 ? result.stdout : undefined;
}

/** Commit the staged state. Returns the new commit, or undefined when there was nothing to commit. */
export async function commitStaged(cwd: string, message: string): Promise<string | undefined> {
  const staged = await git(cwd, ['diff', '--cached', '--quiet'], { allowFail: true });
  if (staged.exitCode === 0) return undefined;
  const result = await run('git', ['commit', '--no-verify', '--no-gpg-sign', '-q', '-F', '-'], {
    cwd,
    input: message,
    env: { ...process.env, ...((await hasIdentity(cwd)) ? {} : IDENTITY_ENV) },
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
  await git(cwd, ['reset', '-q', '--hard', commit]);
  await git(cwd, ['clean', '-fdq']);
}

/** Restore specific paths to their state at `commit` (deleting them if they did not exist there). */
export async function restorePaths(cwd: string, commit: string, paths: string[]): Promise<void> {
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
