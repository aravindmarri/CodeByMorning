import { UserError } from '../util/errors.js';
import { loadConfig } from './config.js';
import * as git from './git.js';
import { isBlocking, scanIntegrity } from './integrity.js';
import { isManifest, scanScope } from './scope.js';
async function resolveBase(cwd, requested) {
    const candidates = requested ? [requested] : ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master', 'develop'];
    const branch = await git.currentBranch(cwd);
    for (const ref of candidates) {
        if (!requested && ref === branch)
            continue;
        const ok = await git.git(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { allowFail: true });
        if (ok.exitCode === 0)
            return ref;
    }
    throw new UserError(requested ? `"${requested}" is not a commit or branch in this repository.` : 'Could not find a base branch to compare with. Pass one: cbm audit --base <branch>');
}
/**
 * Audit the commits on the current branch for weakened checks and scope creep.
 * Uses no AI and needs no session, so it works on any branch, however it was written.
 */
export async function auditBranch(cwd, baseRef) {
    const root = await git.repoRoot(cwd);
    if (!root)
        throw new UserError('This directory is not inside a Git repository. Run this from your project, or try "cbm demo".');
    const head = await git.headCommit(root);
    if (!head)
        throw new UserError('This repository has no commits yet.');
    const ref = await resolveBase(root, baseRef);
    const base = (await git.git(root, ['merge-base', ref, 'HEAD'])).stdout.trim();
    const files = await git.changedFiles(root, base, head);
    const diff = await git.diffText(root, base, head);
    const manifests = [];
    for (const file of files.filter((f) => isManifest(f.path))) {
        const before = await git.showFile(root, base, file.path);
        const after = await git.showFile(root, head, file.path);
        manifests.push({ path: file.path, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) });
    }
    const mainRoot = (await git.mainRepoRoot(root)) ?? root;
    const config = loadConfig(mainRoot);
    const findings = [
        ...scanIntegrity({
            files,
            diff,
            ...(manifests.find((m) => m.path === 'package.json') ? { packageJson: manifests.find((m) => m.path === 'package.json') } : {}),
        }),
        ...scanScope({ files, config, requirements: [], manifests }),
    ];
    return {
        base,
        baseRef: ref,
        head,
        branch: await git.currentBranch(root),
        files,
        findings,
        blocking: findings.filter(isBlocking).length,
        uncommitted: (await git.status(root)).length,
    };
}
