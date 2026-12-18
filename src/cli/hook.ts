import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { toPosix } from '../util/fs.js';
import { matchesAny } from '../util/glob.js';

export interface GuardRules {
  worktree: string;
  protectedPaths: string[];
  allowedPaths: string[];
}

export interface HookInput {
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  cwd?: string;
}

/** Shell commands an unattended agent has no business running. Best effort: this is a guard rail, not a sandbox. */
const DENIED_COMMANDS: Array<{ re: RegExp; why: string }> = [
  { re: /\bgit\s+(?:-\S+\s+)*(?:push|commit|checkout|switch|reset|merge|rebase|worktree|clean|stash|tag|remote|config)\b/, why: 'git history, branches and remotes are managed by CodeByMorning' },
  { re: /\bgit\b.*\s(?:--output(?:=|\s|$)|--no-index\b|--ext-diff\b|-c\s|--exec-path|--upload-pack|--receive-pack)/, why: 'this git option can write files or run other programs' },
  { re: /\bgit\s+branch\s+-[dDmM]\b/, why: 'branches are managed by CodeByMorning' },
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

/** Decide whether a tool call may proceed. Returns a reason when it must be denied. */
export function evaluateGuard(input: HookInput, rules: GuardRules): string | undefined {
  const tool = input.tool_name ?? '';
  const args = input.tool_input ?? {};
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const raw = (args.file_path ?? args.notebook_path ?? args.path) as string | undefined;
    if (typeof raw !== 'string' || raw === '') return undefined;
    const absolute = isAbsolute(raw) ? resolve(raw) : resolve(input.cwd ?? rules.worktree, raw);
    const rel = toPosix(relative(resolve(rules.worktree), absolute));
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      return `CodeByMorning: ${raw} is outside the session worktree. Only files inside ${rules.worktree} may be changed.`;
    }
    const protectedBy = matchesAny(rel, rules.protectedPaths);
    if (protectedBy) return `CodeByMorning: ${rel} is protected (${protectedBy}) and must not be changed in this session.`;
    if (rules.allowedPaths.length > 0 && !matchesAny(rel, rules.allowedPaths)) {
      return `CodeByMorning: ${rel} is outside the directories this session may change (${rules.allowedPaths.join(', ')}).`;
    }
    return undefined;
  }
  if (tool === 'Bash' || tool === 'PowerShell') {
    const command = typeof args.command === 'string' ? args.command : '';
    for (const { re, why } of DENIED_COMMANDS) {
      if (re.test(command)) return `CodeByMorning: this command is not allowed in an unattended session (${why}). If it is truly required, report the requirement as blocked.`;
    }
  }
  return undefined;
}

/** Entry point for `cbm hook guard <sessionDir>`: a Claude Code PreToolUse hook. */
export async function runGuardHook(sessionDir: string | undefined): Promise<number> {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  let reason: string | undefined;
  try {
    const rules = JSON.parse(readFileSync(join(sessionDir ?? '', 'guard.json'), 'utf8')) as GuardRules;
    if (typeof rules.worktree !== 'string' || !Array.isArray(rules.protectedPaths) || !Array.isArray(rules.allowedPaths)) throw new Error('incomplete rules');
    reason = evaluateGuard(JSON.parse(text) as HookInput, rules);
  } catch {
    // Fail closed: a guard that cannot read its rules must not wave tool calls through.
    reason = 'CodeByMorning: the session guard could not read its rules, so this tool call is denied. Report the requirement as blocked.';
  }
  if (reason) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  }
  return 0;
}
