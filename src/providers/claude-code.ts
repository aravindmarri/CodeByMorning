import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, extname, join } from 'node:path';
import { agentBashPatterns } from '../core/checks.js';
import type { ReviewVerdict } from '../core/types.js';
import { scrubEnv } from '../util/env.js';
import { ensureDir, packageRoot, toPosix } from '../util/fs.js';
import { extractJsonObject } from '../util/json.js';
import { type RunResult, run, runShell } from '../util/proc.js';
import { plainLine, redact } from '../util/redact.js';
import { implementPrompt, planPrompt, reviewPrompt } from './prompts.js';
import type { ImplementInput, ImplementOutput, PlanInput, Provider, ProviderContext, ProviderFailure, ProviderHealth, ProviderResult, ReviewInput, ReviewOutput } from './types.js';

/** Variables that would switch `claude -p` from the subscription login to metered API billing. */
export const BILLING_ENV_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const;

const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep'];
/** Planning and review never change files, run commands or reach the network. */
const READ_ONLY_DENIED = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch'];

/** Characters that mean the same thing inside double quotes to sh, cmd.exe and PowerShell: none of them is special. */
const QUOTABLE_PATH = /^[A-Za-z0-9 _.\-/:~+@,()=]+$/;

/**
 * The command line Claude Code runs before each tool call. It is handed to a shell, so every path in
 * it must be one that double quotes fully protect; anything else is refused rather than guessed at.
 */
export function guardHookCommand(sessionDir: string, nodePath: string = process.execPath, cliPath: string = join(packageRoot(), 'bin', 'cbm.js')): string {
  const parts = [nodePath, cliPath, sessionDir].map(toPosix);
  const unsafe = parts.find((part) => !QUOTABLE_PATH.test(part));
  if (unsafe !== undefined) {
    throw new Error(
      `The path "${unsafe}" contains characters that cannot be passed safely to the session guard. Move the project (or Node.js, or CodeByMorning) to a path made of letters, digits, spaces and . _ - only, then start again.`,
    );
  }
  const [node, cli, dir] = parts as [string, string, string];
  return `"${node}" "${cli}" hook guard "${dir}"`;
}

/**
 * Where an npm-installed command really lives on Windows. npm installs a `.cmd` wrapper, which can only be
 * started through cmd.exe; starting the script it wraps with Node directly avoids quoting arguments for cmd.exe.
 */
export function resolveWindowsCommand(name: string, env: NodeJS.ProcessEnv = process.env): { command: string; prefix: string[] } | undefined {
  if (/[\\/]/.test(name) || extname(name) !== '') return undefined;
  const pathValue = env.PATH ?? env.Path ?? '';
  for (const dir of pathValue.split(delimiter).filter(Boolean)) {
    if (existsSync(join(dir, `${name}.exe`))) return { command: join(dir, `${name}.exe`), prefix: [] };
    if (!existsSync(join(dir, `${name}.cmd`))) continue;
    const shim = readShim(join(dir, `${name}.cmd`));
    const target = shim ? join(dir, ...shim) : undefined;
    if (!target || !existsSync(target)) return undefined;
    return extname(target).toLowerCase() === '.exe' ? { command: target, prefix: [] } : { command: process.execPath, prefix: [target] };
  }
  return undefined;
}

/**
 * The script or program an npm `.cmd` wrapper starts, as path segments relative to the wrapper's own
 * directory. The wrapper is always written with Windows separators; splitting it into segments lets the
 * caller join them natively, so the result is the same file whichever platform reads the wrapper.
 */
export function readShim(file: string): string[] | undefined {
  try {
    // npm wrappers also name "%dp0%\\node.exe" as the interpreter to prefer; the program is the last path.
    const targets = [...readFileSync(file, 'utf8').matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+?\.(?:c?js|mjs|exe))"/gi)].map((match) => match[1] ?? '').filter((target) => !/^node\.exe$/i.test(target));
    const target = targets.at(-1);
    if (!target) return undefined;
    const segments = target.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');
    if (segments.length === 0 || segments.some((segment) => segment.includes(':'))) return undefined;
    return segments;
  } catch {
    return undefined;
  }
}

/** Quote one argument for cmd.exe, or return undefined when it holds something double quotes do not protect there. */
export function quoteForCmd(arg: string): string | undefined {
  if (/["%!\r\n]/.test(arg)) return undefined;
  return /[\s()*|&<>^,;=]/.test(arg) || arg === '' ? `"${arg}"` : arg;
}
const WRITE_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'TodoWrite'];
const NEVER = [
  'Bash(git push *)',
  'Bash(git commit *)',
  'Bash(git checkout *)',
  'Bash(git switch *)',
  'Bash(git reset *)',
  'Bash(git merge *)',
  'Bash(git rebase *)',
  'Bash(git worktree *)',
  'Bash(git branch *)',
  'Bash(gh *)',
  'Bash(npm publish *)',
  'Bash(dotnet nuget push *)',
];

const USAGE_LIMIT = /hit your (?:session|weekly|usage|5-hour) limit|usage limit reached|you'?ve reached your (?:usage )?limit|limit (?:will )?resets?|out of extra usage/i;
const RATE_LIMIT = /\b429\b|rate.?limit|overloaded/i;
const NOT_SIGNED_IN = /not logged in|please run \/login|invalid api key|authentication_error|oauth token has expired|failed to authenticate|oauth session expired|credit balance is too low/i;

export interface ClaudeResult {
  result?: string;
  is_error?: boolean;
  subtype?: string;
  session_id?: string;
  total_cost_usd?: number;
  structured_output?: unknown;
}

/** Wall-clock fields of an instant in a named time zone, as if they were UTC. Throws for an unknown zone. */
function wallClock(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(instant));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
}

/** The next time the clock in `timeZone` shows hours:minutes, strictly after `now`. */
function nextInZone(hours: number, minutes: number, timeZone: string, now: Date): Date | undefined {
  try {
    const local = new Date(wallClock(now.getTime(), timeZone));
    for (let dayOffset = 0; dayOffset <= 2; dayOffset++) {
      const wanted = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + dayOffset, hours, minutes);
      // The zone's offset can differ between now and the target (a clock change overnight), so settle it twice.
      let instant = wanted - (wallClock(now.getTime(), timeZone) - now.getTime());
      instant = wanted - (wallClock(instant, timeZone) - instant);
      instant = wanted - (wallClock(instant, timeZone) - instant);
      if (instant > now.getTime()) return new Date(instant);
    }
  } catch {
    // An unknown zone name.
  }
  return undefined;
}

/**
 * Work out when a usage limit resets from the provider's message, if it says.
 *
 * A wrong time is worse than none: it makes the session wait too long or wake too early. So
 * only forms that can be read with certainty are accepted (an epoch, an ISO timestamp with an
 * offset, a time of day with an optional IANA zone or UTC); anything else gives undefined and
 * the session pauses until the developer resumes it.
 */
export function parseResetTime(text: string, now: Date = new Date()): string | undefined {
  const epoch = /\|(\d{10})\b/.exec(text)?.[1];
  if (epoch) return new Date(Number(epoch) * 1000).toISOString();

  const iso = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/.exec(text)?.[0];
  if (iso) {
    const parsed = Date.parse(iso);
    return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
  }

  // "3am", "3:30pm" or "15:00": minutes or am/pm must be present, and the number must not be part of a date.
  const clock = /\bresets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?![\w/:-]|\.\d)(?:\s*\(?([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)\)?)?/i.exec(text);
  if (!clock || (clock[2] === undefined && clock[3] === undefined)) return undefined;
  let hours = Number(clock[1]);
  const minutes = clock[2] ? Number(clock[2]) : 0;
  const meridiem = clock[3]?.toLowerCase();
  if (meridiem && (hours < 1 || hours > 12)) return undefined;
  if (meridiem === 'pm' && hours < 12) hours += 12;
  if (meridiem === 'am' && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return undefined;

  const zone = clock[4];
  // Only unambiguous zones: UTC/GMT or an IANA name such as America/New_York. Abbreviations like
  // "EST" or "IST" mean different things in different places, and an ordinary word is not a zone.
  if (zone !== undefined && /^(?:utc|gmt|z)$/i.test(zone)) return nextInZone(hours, minutes, 'UTC', now)?.toISOString();
  if (zone?.includes('/')) return nextInZone(hours, minutes, zone, now)?.toISOString();
  if (zone !== undefined && /^(?:[A-Z]{2,5}|[ecmp][sd]t|bst|cest|cet|ist|jst|ae[sd]t|tomorrow)$/.test(zone)) return undefined;
  const target = new Date(now);
  target.setHours(hours, minutes, 0, 0);
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
  return target.toISOString();
}

/** Classify a finished `claude -p` process. Exported for tests. */
export function classify(result: RunResult, now: Date = new Date()): { ok: true; payload: ClaudeResult } | ProviderFailure {
  if (result.spawnError) {
    return { ok: false, kind: 'unavailable', message: `Claude Code could not be started (${result.spawnError}). Install it and make sure "claude" is on your PATH.` };
  }
  if (result.timedOut) return { ok: false, kind: 'timeout', message: 'The agent did not finish within its time budget.' };
  const parsed = extractJsonObject(result.stdout) as ClaudeResult | undefined;
  const text = `${parsed?.result ?? ''}\n${parsed ? '' : result.stdout}\n${result.stderr}`;
  const failed = result.exitCode !== 0 || parsed?.is_error === true || !parsed;
  if (failed) {
    if (USAGE_LIMIT.test(text)) {
      const resetAt = parseResetTime(text, now);
      return { ok: false, kind: 'usage_limit', message: firstLine(text), ...(resetAt ? { resetAt } : {}) };
    }
    if (NOT_SIGNED_IN.test(text)) {
      return { ok: false, kind: 'unavailable', message: `Claude Code is not signed in (${firstLine(text)}). Sign in by running "claude" and then /login, then continue with "cbm resume".` };
    }
    if (RATE_LIMIT.test(text)) return { ok: false, kind: 'usage_limit', message: firstLine(text) };
    return { ok: false, kind: 'error', message: firstLine(text) || `claude exited with code ${result.exitCode}` };
  }
  return { ok: true, payload: parsed };
}

function firstLine(text: string): string {
  return (
    redact(text)
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0)
      ?.slice(0, 300) ?? ''
  );
}

export class ClaudeCodeProvider implements Provider {
  readonly name = 'claude-code';
  readonly simulated = false;
  private calls = 0;
  private guardVerified = false;
  private modes: string | undefined;

  constructor(private readonly executable = process.env.CBM_CLAUDE_BIN ?? 'claude') {}

  async health(): Promise<ProviderHealth> {
    const result = await this.spawn(['--version'], { timeoutMs: 20_000 });
    if (result.spawnError || result.exitCode !== 0) {
      return { available: false, detail: 'Claude Code was not found on PATH. Install it from https://claude.com/claude-code.' };
    }
    return { available: true, detail: 'Claude Code is installed. Sign-in is checked when the session starts.', version: result.stdout.trim().split('\n')[0] ?? '' };
  }

  async plan(ctx: ProviderContext, input: PlanInput): Promise<ProviderResult<{ plan: unknown; costUsd?: number }>> {
    const outcome = await this.invoke(ctx, 'plan', planPrompt(input), READ_ONLY_TOOLS, true);
    if (!outcome.ok) return outcome;
    const plan = outcome.payload.structured_output ?? extractJsonObject(outcome.payload.result ?? '');
    if (!plan) return { ok: false, kind: 'error', message: 'The planner did not return a JSON plan.' };
    return { ok: true, plan, ...cost(outcome.payload) };
  }

  async implement(ctx: ProviderContext, input: ImplementInput): Promise<ProviderResult<ImplementOutput>> {
    const config = ctx.session.config;
    const commands = agentBashPatterns(config.allowedCommands);
    // Read-only git in exact forms only: a wildcard would admit options such as --output that write files.
    const readOnlyGit = ['Bash(git status)', 'Bash(git status --short)', 'Bash(git diff)', 'Bash(git diff --stat)', 'Bash(git log --oneline -20)'];
    const tools = [...WRITE_TOOLS, ...readOnlyGit, ...commands, ...config.provider.extraAllowedTools];
    const prompt = implementPrompt(input, {
      branch: ctx.session.workspace?.branch ?? '',
      protectedPaths: config.protectedPaths,
      allowedPaths: config.allowedPaths,
      checkCommands: ctx.session.checks.map((c) => c.command),
    });
    const outcome = await this.invoke(ctx, `${input.requirement.id}-a${input.attempt}`, prompt, tools, false);
    if (!outcome.ok) return outcome;
    const reply = extractJsonObject(outcome.payload.result ?? '') as { claim?: string; summary?: string; blocker?: string } | undefined;
    const claim = reply?.claim === 'blocked' || reply?.claim === 'partial' || reply?.claim === 'complete' ? reply.claim : 'partial';
    return {
      ok: true,
      claim,
      summary: plainLine(typeof reply?.summary === 'string' ? reply.summary : (outcome.payload.result ?? '').slice(0, 1500)) || 'The agent gave no summary.',
      ...(typeof reply?.blocker === 'string' && reply.blocker ? { blocker: plainLine(reply.blocker) } : {}),
      ...cost(outcome.payload),
    };
  }

  async review(ctx: ProviderContext, input: ReviewInput): Promise<ProviderResult<ReviewOutput>> {
    const outcome = await this.invoke(ctx, `review-${ctx.session.reviews.length + 1}`, reviewPrompt(input), READ_ONLY_TOOLS, true);
    if (!outcome.ok) return outcome;
    const reply = extractJsonObject(outcome.payload.result ?? '') as { verdicts?: unknown; notes?: unknown } | undefined;
    if (!reply || !Array.isArray(reply.verdicts)) return { ok: false, kind: 'error', message: 'The reviewer did not return JSON verdicts.' };
    const verdicts: ReviewVerdict[] = [];
    for (const raw of reply.verdicts) {
      if (typeof raw !== 'object' || raw === null) continue;
      const v = raw as Record<string, unknown>;
      if (typeof v.requirementId !== 'string') continue;
      const verdict = v.verdict === 'approve' || v.verdict === 'reject' ? v.verdict : 'uncertain';
      verdicts.push({ requirementId: plainLine(v.requirementId), verdict, reason: typeof v.reason === 'string' ? plainLine(v.reason) : '' });
    }
    const notes = Array.isArray(reply.notes) ? reply.notes.filter((n): n is string => typeof n === 'string').map(plainLine) : [];
    return { ok: true, verdicts, notes, ...cost(outcome.payload) };
  }

  private async invoke(ctx: ProviderContext, label: string, prompt: string, tools: string[], readOnly: boolean): Promise<{ ok: true; payload: ClaudeResult } | ProviderFailure> {
    let settings: string;
    try {
      settings = this.writeGuard(ctx);
    } catch (err) {
      return { ok: false, kind: 'unavailable', message: (err as Error).message };
    }
    const guardProblem = await this.verifyGuard(ctx);
    if (guardProblem) return { ok: false, kind: 'unavailable', message: guardProblem };
    const args = ['-p', '--output-format', 'json', '--settings', settings];
    if (!readOnly) args.push('--permission-mode', 'acceptEdits');
    // Read-only roles get the mode that refuses whatever is not pre-approved, so a setting in the repository
    // cannot choose a looser one for them. Only passed when this Claude Code lists it.
    else if (await this.supportsMode('dontAsk')) args.push('--permission-mode', 'dontAsk');
    if (ctx.session.config.provider.model) args.push('--model', ctx.session.config.provider.model);
    args.push('--allowedTools', ...tools);
    args.push('--disallowedTools', ...(readOnly ? READ_ONLY_DENIED : NEVER));
    const result = await this.spawn(args, { cwd: ctx.cwd, timeoutMs: ctx.timeoutMs, input: prompt, ctx });
    this.calls++;
    const evidence = join(ctx.sessionDir, 'evidence');
    ensureDir(evidence);
    writeFileSync(
      join(evidence, `agent-${String(this.calls).padStart(2, '0')}-${label}.txt`.replace(/[^\w./\\:-]+/g, '_')),
      redact(`# exit ${result.exitCode}${result.timedOut ? ' (timed out)' : ''}\n\n${result.stdout}\n${result.stderr}`),
      'utf8',
    );
    return classify(result);
  }

  private async supportsMode(mode: string): Promise<boolean> {
    if (this.modes === undefined) {
      const help = await this.spawn(['--help'], { timeoutMs: 20_000 });
      this.modes = /--permission-mode[\s\S]{0,400}?\(choices:([^)]*)\)/.exec(help.stdout)?.[1] ?? '';
    }
    return this.modes.includes(`"${mode}"`);
  }

  /**
   * Run the guard once, the way Claude Code will, and require it to deny a push and allow a test run.
   * A guard that cannot start would otherwise let every tool call through unnoticed.
   * Returns what is wrong, or undefined when the guard works.
   */
  async verifyGuard(ctx: ProviderContext): Promise<string | undefined> {
    if (this.guardVerified) return undefined;
    let command: string;
    try {
      command = guardHookCommand(ctx.sessionDir);
    } catch (err) {
      return (err as Error).message;
    }
    const probe = (tool_input: Record<string, string>) =>
      runShell(command, { cwd: ctx.cwd, timeoutMs: 15_000, env: this.childEnv(ctx), input: JSON.stringify({ tool_name: 'Bash', tool_input, cwd: ctx.cwd }) });
    const denied = await probe({ command: 'git push origin HEAD' });
    const allowed = await probe({ command: 'npm test' });
    const saysDeny = /"permissionDecision"\s*:\s*"deny"/.test(denied.stdout);
    if (denied.exitCode !== 0 || !saysDeny || allowed.exitCode !== 0 || allowed.stdout.trim() !== '') {
      const detail = plainLine(redact(denied.spawnError ?? denied.stderr ?? '')).slice(0, 200);
      return `The session guard did not work when tested (${detail || `exit ${denied.exitCode}`}), so no assistant was started. Check that Node.js and CodeByMorning are installed where the guard can run them, then continue with "cbm resume".`;
    }
    this.guardVerified = true;
    return undefined;
  }

  /** Write the settings file that installs CBM's PreToolUse guard for this one invocation. */
  private writeGuard(ctx: ProviderContext): string {
    const config = ctx.session.config;
    ensureDir(ctx.sessionDir);
    writeFileSync(join(ctx.sessionDir, 'guard.json'), JSON.stringify({ worktree: toPosix(ctx.cwd), protectedPaths: config.protectedPaths, allowedPaths: config.allowedPaths }, null, 2), 'utf8');
    const command = guardHookCommand(ctx.sessionDir);
    const settings = {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell',
            hooks: [{ type: 'command', command, timeout: 15 }],
          },
        ],
      },
    };
    const file = join(ctx.sessionDir, 'claude-settings.json');
    writeFileSync(file, JSON.stringify(settings, null, 2), 'utf8');
    return file;
  }

  private childEnv(ctx?: ProviderContext): NodeJS.ProcessEnv {
    // Credentials in the developer's shell are not handed to an unattended agent. Dropping the
    // billing variables also stops a stray API key from silently switching the run to metered
    // API billing; Claude Code then uses its own stored login.
    const config = ctx?.session.config;
    // Claude Code's own subscription sign-in can arrive through its CLAUDE_CODE_OAUTH_* variables
    // (for example after "claude setup-token"). Those are the login this run is meant to use, so
    // they stay; they are passed through untouched and never read or logged here.
    const login = Object.keys(process.env).filter((name) => /^CLAUDE_CODE_OAUTH_/i.test(name));
    const keep = [...(config?.keepEnv ?? []), ...login, ...(config?.provider.allowApiBilling ? BILLING_ENV_VARS : [])];
    return scrubEnv(process.env, keep);
  }

  private async spawn(args: string[], options: { cwd?: string; timeoutMs: number; input?: string; ctx?: ProviderContext }): Promise<RunResult> {
    const base = {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      timeoutMs: options.timeoutMs,
      ...(options.input !== undefined ? { input: options.input } : {}),
      env: this.childEnv(options.ctx),
      ...(options.ctx?.onSpawn ? { onSpawn: options.ctx.onSpawn } : {}),
    };
    const direct = await run(this.executable, args, base);
    if (direct.spawnError && process.platform === 'win32') {
      // npm-installed CLIs are .cmd wrappers on Windows. Start what the wrapper starts, without a shell.
      const resolved = resolveWindowsCommand(this.executable, base.env);
      if (resolved) return run(resolved.command, [...resolved.prefix, ...args], base);
      // Last resort: through cmd.exe, and only when every argument survives its quoting rules unchanged.
      const quoted = args.map(quoteForCmd);
      if (quoted.every((a): a is string => a !== undefined) && QUOTABLE_PATH.test(this.executable)) {
        const viaShell = await run(`"${this.executable}"`, quoted, { ...base, shell: true });
        if (!/is not recognized|not found/i.test(viaShell.stderr)) return viaShell;
      }
    }
    return direct;
  }
}

function cost(payload: ClaudeResult): { costUsd?: number } {
  return typeof payload.total_cost_usd === 'number' ? { costUsd: payload.total_cost_usd } : {};
}
