import { UserError } from '../util/errors.js';
import { loadConfig } from './config.js';
import * as git from './git.js';
import { type DiffFinding, isBlocking, scanIntegrity } from './integrity.js';
import { type ScopeFinding, isManifest, scanScope } from './scope.js';

export interface AuditResult {
  base: string;
  baseRef: string;
  head: string;
  branch: string;
  files: git.ChangedFile[];
  findings: Array<DiffFinding | ScopeFinding>;
  /** False when the diff was too long to read completely; a `diff-incomplete` finding then blocks the audit. */
  complete: boolean;
  blocking: number;
  uncommitted: number;
}

async function resolveBase(cwd: string, requested?: string): Promise<string> {
  const candidates = requested ? [requested] : ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master', 'develop'];
  const branch = await git.currentBranch(cwd);
  for (const ref of candidates) {
    if (!requested && ref === branch) continue;
    const ok = await git.git(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { allowFail: true });
    if (ok.exitCode === 0) return ref;
  }
  throw new UserError(requested ? `"${requested}" is not a commit or branch in this repository.` : 'Could not find a base branch to compare with. Pass one: cbm audit --base <branch>');
}

/** Where the current branch left `ref`, or a one-line error explaining why that cannot be found. */
async function mergeBase(root: string, ref: string): Promise<string> {
  const result = await git.git(root, ['merge-base', ref, 'HEAD'], { allowFail: true });
  if (result.exitCode === 0) return result.stdout.trim();
  const shallow = (await git.git(root, ['rev-parse', '--is-shallow-repository'], { allowFail: true })).stdout.trim() === 'true';
  if (shallow) {
    throw new UserError(
      `This clone's history is too shallow to find where the branch started from ${ref}. Fetch the full history with "git fetch --unshallow" (in CI, check out with fetch-depth: 0), then run the audit again.`,
    );
  }
  throw new UserError(`The current branch and ${ref} have no commit in common, so there is no starting point to audit from. Pass another base: cbm audit --base <branch>`);
}

/**
 * The session's size limits keep an unattended agent small. A branch being audited may be large for
 * good reasons, so its size is reported as something to review in parts, not as a blocking problem.
 */
function asAuditFinding(finding: ScopeFinding): ScopeFinding {
  if (finding.rule === 'too-many-files') {
    const count = /^(\d+)/.exec(finding.message)?.[1] ?? 'Many';
    return { ...finding, severity: 'low', message: `${count} files changed; review a change this large in parts.` };
  }
  if (finding.rule === 'change-too-large') {
    const count = /^(\d+)/.exec(finding.message)?.[1] ?? 'Many';
    return { ...finding, severity: 'low', message: `${count} lines changed; review a change this large in parts.` };
  }
  return finding;
}

/**
 * Audit the commits on the current branch for weakened checks and scope creep.
 * Uses no AI and needs no session, so it works on any branch, however it was written.
 */
export async function auditBranch(cwd: string, baseRef?: string): Promise<AuditResult> {
  const root = await git.repoRoot(cwd);
  if (!root) throw new UserError('This directory is not inside a Git repository. Run this from your project, or try "cbm demo".');
  const head = await git.headCommit(root);
  if (!head) throw new UserError('This repository has no commits yet.');
  const ref = await resolveBase(root, baseRef);
  const base = await mergeBase(root, ref);
  let files: git.ChangedFile[];
  try {
    files = await git.changedFiles(root, base, head);
  } catch (err) {
    if (err instanceof git.OutputTooLargeError) throw new UserError(`The audit could not be completed. ${err.message}`);
    throw err;
  }
  const scanned = await git.diffForScan(root, base, head);
  const manifests: Array<{ path: string; before?: string; after?: string }> = [];
  for (const file of files.filter((f) => isManifest(f.path))) {
    const before = await git.showFile(root, base, file.path);
    const after = await git.showFile(root, head, file.path);
    manifests.push({ path: file.path, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) });
  }
  const mainRoot = (await git.mainRepoRoot(root)) ?? root;
  const config = loadConfig(mainRoot);
  const findings: Array<DiffFinding | ScopeFinding> = [
    ...scanIntegrity({
      files,
      diff: scanned.text,
      ...(scanned.complete ? {} : { incompleteAt: scanned.limit }),
      ...(manifests.find((m) => m.path === 'package.json') ? { packageJson: manifests.find((m) => m.path === 'package.json') as { before?: string; after?: string } } : {}),
    }),
    ...scanScope({ files, config, requirements: [], manifests }).map(asAuditFinding),
  ];
  return {
    base,
    baseRef: ref,
    head,
    branch: await git.currentBranch(root),
    files,
    findings,
    complete: scanned.complete,
    blocking: findings.filter(isBlocking).length,
    uncommitted: (await git.status(root)).length,
  };
}
