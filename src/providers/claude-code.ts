import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReviewVerdict } from '../core/types.js';
import { scrubEnv } from '../util/env.js';
import { ensureDir, packageRoot, toPosix } from '../util/fs.js';
import { extractJsonObject } from '../util/json.js';
import { type RunResult, run } from '../util/proc.js';
import { redact } from '../util/redact.js';
import { parseUntil } from '../util/time.js';
import { implementPrompt, planPrompt, reviewPrompt } from './prompts.js';
import type { ImplementInput, ImplementOutput, PlanInput, Provider, ProviderContext, ProviderFailure, ProviderHealth, ProviderResult, ReviewInput, ReviewOutput } from './types.js';

/** Variables that would switch `claude -p` from the subscription login to metered API billing. */
export const BILLING_ENV_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const;

const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep'];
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

/** Work out when a usage limit resets from the provider's message, if it says. */
export function parseResetTime(text: string, now: Date = new Date()): string | undefined {
  const epoch = /\|(\d{10})\b/.exec(text)?.[1];
  if (epoch) return new Date(Number(epoch) * 1000).toISOString();
  const clock = /resets?\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i.exec(text)?.[1];
  if (clock) {
    try {
      return parseUntil(clock, now).toISOString();
    } catch {
      return undefined;
    }
  }
  return undefined;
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
    const commands = config.allowedCommands.flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]);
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
      summary: reply?.summary ?? (outcome.payload.result ?? '').slice(0, 1500) ?? 'The agent gave no summary.',
      ...(reply?.blocker ? { blocker: reply.blocker } : {}),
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
      verdicts.push({ requirementId: v.requirementId, verdict, reason: typeof v.reason === 'string' ? v.reason : '' });
    }
    const notes = Array.isArray(reply.notes) ? reply.notes.filter((n): n is string => typeof n === 'string') : [];
    return { ok: true, verdicts, notes, ...cost(outcome.payload) };
  }

  private async invoke(ctx: ProviderContext, label: string, prompt: string, tools: string[], readOnly: boolean): Promise<{ ok: true; payload: ClaudeResult } | ProviderFailure> {
    const settings = this.writeGuard(ctx);
    const args = ['-p', '--output-format', 'json', '--settings', settings];
    if (!readOnly) args.push('--permission-mode', 'acceptEdits');
    if (ctx.session.config.provider.model) args.push('--model', ctx.session.config.provider.model);
    args.push('--allowedTools', ...tools);
    args.push('--disallowedTools', ...(readOnly ? ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash'] : NEVER));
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

  /** Write the settings file that installs CBM's PreToolUse guard for this one invocation. */
  private writeGuard(ctx: ProviderContext): string {
    const config = ctx.session.config;
    ensureDir(ctx.sessionDir);
    writeFileSync(join(ctx.sessionDir, 'guard.json'), JSON.stringify({ worktree: toPosix(ctx.cwd), protectedPaths: config.protectedPaths, allowedPaths: config.allowedPaths }, null, 2), 'utf8');
    const cli = toPosix(join(packageRoot(), 'bin', 'cbm.js'));
    const settings = {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell',
            hooks: [{ type: 'command', command: `node "${cli}" hook guard "${toPosix(ctx.sessionDir)}"`, timeout: 15 }],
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
      // npm-installed CLIs are .cmd shims on Windows and need the shell.
      const quoted = args.map((a) => (/[\s()*|&<>^"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a));
      const viaShell = await run(this.executable, quoted, { ...base, shell: true });
      if (!/is not recognized|not found/i.test(viaShell.stderr)) return viaShell;
    }
    return direct;
  }
}

function cost(payload: ClaudeResult): { costUsd?: number } {
  return typeof payload.total_cost_usd === 'number' ? { costUsd: payload.total_cost_usd } : {};
}
