import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { toPosix } from '../util/fs.js';
import { matchesAny } from '../util/glob.js';
/** Options that can sit between `git` and its subcommand, including the ones that point it at another repository. */
const GIT_OPTIONS = String.raw `(?:(?:-[Cc]|--git-dir|--work-tree|--namespace|--exec-path)(?:\s+|=)(?:"[^"]*"|'[^']*'|\S+)\s+|-\S+\s+)*`;
/** Shell commands an unattended agent has no business running. Best effort: this is a guard rail, not a sandbox. */
const DENIED_COMMANDS = [
    {
        re: new RegExp(String.raw `\bgit\s+${GIT_OPTIONS}(?:push|commit|checkout|switch|restore|reset|merge|rebase|cherry-pick|revert|worktree|clean|stash|tag|remote|config|update-ref|symbolic-ref|filter-branch)\b`),
        why: 'git history, branches and remotes are managed by CodeByMorning',
    },
    { re: /\bgit\b.*\s(?:--output(?:=|\s|$)|--no-index\b|--ext-diff\b|-c\s|--exec-path|--upload-pack|--receive-pack)/, why: 'this git option can write files or run other programs' },
    { re: new RegExp(String.raw `\bgit\s+${GIT_OPTIONS}branch\b.*\s(?:-[a-zA-Z]*[dDmMfcC]\b|--(?:force|delete|move|copy)\b)`), why: 'branches are managed by CodeByMorning' },
    { re: /\bgh\s+\S+/, why: 'GitHub operations are left to the developer' },
    { re: /\b(?:npm|pnpm|yarn|bun)\s+publish\b|\bdotnet\s+nuget\s+push\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b/, why: 'publishing is never automatic' },
    {
        re: /\b(?:kubectl|helm)\s+(?:apply|delete|upgrade|install|rollout)\b|\bterraform\s+(?:apply|destroy)\b|\b(?:vercel|netlify|firebase|flyctl|fly|heroku|az|aws|gcloud)\s+.*(?:\bdeploy\b|--prod\b|\bpublish\b|\brelease\b)/,
        why: 'deployments are never automatic',
    },
    {
        re: /\b(?:curl|wget|iwr|Invoke-WebRequest|Invoke-RestMethod|irm)\b[^|\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|iex|Invoke-Expression|node|python3?)\b/i,
        why: 'piping a download into an interpreter runs untrusted code',
    },
    {
        re: /\brm\s+(?:-[a-zA-Z]*\s+)*-[a-zA-Z]*r[a-zA-Z]*\s+(?:-[a-zA-Z]*\s+)*["']?(?:\/(?:["'\s*]|$)|~|\$HOME|\.\.|[A-Za-z]:[\\/]|\/(?:etc|usr|var|home|bin|opt|root|Users|System|Library)\b)/,
        why: 'recursive deletion outside the worktree',
    },
    { re: /\bRemove-Item\b.*-Recurse\b.*(?:\s|["'])(?:[A-Za-z]:[\\/]|~|\.\.|\$HOME|\$env:)/i, why: 'recursive deletion outside the worktree' },
    { re: /\b(?:DROP|TRUNCATE)\s+(?:TABLE|DATABASE|SCHEMA)\b/i, why: 'destructive database statements are never automatic' },
    { re: /\bsudo\b|\bchmod\s+-R\s+777\b|\bformat\s+[A-Za-z]:/i, why: 'privileged or destructive system commands are not allowed' },
];
/**
 * The real location of a path that may not exist yet: links are followed in the deepest part
 * that does exist, and the remaining names are appended. Without this a link inside the
 * worktree could point a write anywhere.
 */
function canonical(path, target) {
    let current = target;
    const tail = [];
    for (let hops = 0; hops < 64; hops++) {
        try {
            return path.join(realpathSync.native(current), ...tail);
        }
        catch {
            try {
                if (lstatSync(current).isSymbolicLink()) {
                    // A link whose target does not exist yet: writing through it creates the target.
                    current = path.resolve(path.dirname(current), readlinkSync(current));
                    continue;
                }
            }
            catch {
                // Not there at all; fall through to the parent.
            }
            const parent = path.dirname(current);
            if (parent === current)
                return target;
            tail.unshift(path.basename(current));
            current = parent;
        }
    }
    return target;
}
/** Decide whether a tool call may proceed. Returns a reason when it must be denied. */
export function evaluateGuard(input, rules) {
    const tool = input.tool_name ?? '';
    const args = input.tool_input ?? {};
    if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
        const raw = (args.file_path ?? args.notebook_path ?? args.path);
        if (typeof raw !== 'string' || raw === '')
            return undefined;
        // A Windows worktree is judged by Windows rules whatever this process runs on, so the decision
        // depends on the paths and not on the machine evaluating them.
        const windows = process.platform === 'win32' || /^(?:[A-Za-z]:[\\/]|\\\\)/.test(rules.worktree);
        const path = windows ? win32 : posix;
        const native = (process.platform === 'win32') === windows;
        const settle = (p) => (native ? canonical(path, p) : p);
        const outside = `CodeByMorning: ${raw} is outside the session worktree. Only files inside ${rules.worktree} may be changed.`;
        const worktree = settle(path.resolve(rules.worktree));
        const absolute = settle(path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(input.cwd ?? rules.worktree, raw));
        let rel = toPosix(path.relative(worktree, absolute));
        if (rel === '' || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel))
            return outside;
        if (windows) {
            // Windows drops trailing dots and spaces from a name and treats "name:stream" as part of the same file.
            if (rel.includes(':'))
                return outside;
            rel = rel
                .split('/')
                .map((segment) => segment.replace(/[. ]+$/, ''))
                .join('/');
            if (rel === '' || rel.split('/').includes(''))
                return outside;
        }
        const platform = windows ? 'win32' : process.platform;
        const protectedBy = matchesAny(rel, rules.protectedPaths, platform);
        if (protectedBy)
            return `CodeByMorning: ${rel} is protected (${protectedBy}) and must not be changed in this session.`;
        if (rules.allowedPaths.length > 0 && !matchesAny(rel, rules.allowedPaths, platform)) {
            return `CodeByMorning: ${rel} is outside the directories this session may change (${rules.allowedPaths.join(', ')}).`;
        }
        return undefined;
    }
    if (tool === 'Bash' || tool === 'PowerShell') {
        const command = typeof args.command === 'string' ? args.command : '';
        for (const { re, why } of DENIED_COMMANDS) {
            if (re.test(command))
                return `CodeByMorning: this command is not allowed in an unattended session (${why}). If it is truly required, report the requirement as blocked.`;
        }
    }
    return undefined;
}
/** Entry point for `cbm hook guard <sessionDir>`: a Claude Code PreToolUse hook. */
export async function runGuardHook(sessionDir) {
    let reason;
    let failed = false;
    try {
        let text = '';
        for await (const chunk of process.stdin)
            text += chunk;
        const rules = JSON.parse(readFileSync(join(sessionDir ?? '', 'guard.json'), 'utf8'));
        if (typeof rules.worktree !== 'string' || !Array.isArray(rules.protectedPaths) || !Array.isArray(rules.allowedPaths))
            throw new Error('incomplete rules');
        reason = evaluateGuard(JSON.parse(text), rules);
    }
    catch {
        // Fail closed: a guard that cannot read its rules must not wave tool calls through.
        failed = true;
        reason = 'CodeByMorning: the session guard could not read its rules, so this tool call is denied. Report the requirement as blocked.';
    }
    if (reason) {
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
    }
    if (failed) {
        // Exit code 2 is the one Claude Code treats as "block this call" even if it cannot parse the output above.
        process.stderr.write(`${reason}\n`);
        return 2;
    }
    return 0;
}
