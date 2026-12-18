import { basename } from 'node:path';
import { BILLING_ENV_VARS, UNKNOWN_AUTH_FIX } from '../providers/claude-code.js';
import type { Provider, ProviderHealth } from '../providers/types.js';
import { run } from '../util/proc.js';
import { ConfigError, loadConfig } from './config.js';
import { type Detection, detect } from './detect.js';
import * as git from './git.js';
import { SessionStore, listSessionIds } from './session.js';
import type { Config, RepoSnapshot } from './types.js';

export type Level = 'ok' | 'warn' | 'fail' | 'info';

export interface ReadinessItem {
  level: Level;
  label: string;
  detail: string;
  /** What to do about it, when something can be done. */
  fix?: string;
}

export interface Readiness {
  items: ReadinessItem[];
  /** True when nothing would stop a session from starting. */
  ready: boolean;
  repoRoot?: string;
  detection?: Detection;
  config?: Config;
}

export async function snapshotRepo(root: string): Promise<RepoSnapshot> {
  const head = await git.headCommit(root);
  if (!head) throw new Error('This repository has no commits yet. Make an initial commit first so there is something to branch from.');
  const dirty = await git.dirtyFingerprint(root);
  return { root, name: basename(root), baseBranch: await git.currentBranch(root), baseCommit: head, dirtyFiles: dirty.files, dirtyFingerprint: dirty.fingerprint };
}

const SIGN_IN_FIX = 'Run "claude auth login" in a terminal, then run "cbm doctor" again.';

/**
 * Whether a real session may start, from the provider's health. Only what is certain to fail is refused:
 * an assistant that is missing or definitely signed out. A sign-in that could not be checked, or that may
 * lapse during the run, is a warning: the session itself pauses on a sign-in failure and can be resumed.
 */
export function startCheck(health: ProviderHealth): { refusal?: string; warnings: string[] } {
  if (!health.available) return { refusal: `${health.detail}\nRun "cbm doctor" for a full readiness check.`, warnings: [] };
  const auth = health.auth;
  if (!auth) return { warnings: [] };
  if (auth.state === 'signed_out') {
    return { refusal: `${auth.detail} No session was started.\nRun "claude auth login" in a terminal, then run this command again.`, warnings: [] };
  }
  return { warnings: [...(auth.state === 'unknown' ? [`${auth.detail} ${UNKNOWN_AUTH_FIX}`] : []), ...auth.warnings] };
}

/** The "before bed" check:everything a developer should know before leaving a session unattended. */
export async function checkReadiness(cwd: string, provider?: Provider): Promise<Readiness> {
  const items: ReadinessItem[] = [];
  const add = (level: Level, label: string, detail: string, fix?: string) => items.push({ level, label, detail, ...(fix ? { fix } : {}) });

  const major = Number(process.versions.node.split('.')[0]);
  add(major >= 22 ? 'ok' : 'fail', 'Node.js', `v${process.versions.node}`, major >= 22 ? undefined : 'CodeByMorning needs Node.js 22 or newer.');

  const gitVersion = await git.gitVersion();
  if (!gitVersion) {
    add('fail', 'Git', 'not found', 'Install Git and make sure it is on your PATH.');
    return { items, ready: false };
  }
  add('ok', 'Git', gitVersion);

  const root = await git.mainRepoRoot(cwd);
  if (!root) {
    add('fail', 'Repository', 'This directory is not inside a Git repository.', 'Run this from your project, or try "cbm demo" to see CodeByMorning on a sample project.');
    if (provider) await providerItems(provider, add);
    return { items, ready: false };
  }
  const head = await git.headCommit(root);
  const branch = await git.currentBranch(root);
  if (!head) {
    add('fail', 'Repository', `${root} has no commits yet.`, 'Make an initial commit so there is something to branch from.');
    return { items, ready: false, repoRoot: root };
  }
  add('ok', 'Repository', `${basename(root)} on ${branch} at ${head.slice(0, 8)}`);

  const dirty = (await git.dirtyFingerprint(root)).files;
  if (dirty.length > 0) {
    add(
      'warn',
      'Working tree',
      `${dirty.length} uncommitted file${dirty.length === 1 ? '' : 's'} (${dirty.slice(0, 3).join(', ')}${dirty.length > 3 ? ', ...' : ''}). They will be left exactly as they are.`,
      'The session starts from your last commit, so uncommitted work is not part of it. Commit first if the session should build on it.',
    );
  } else {
    add('ok', 'Working tree', 'clean');
  }

  let config: Config | undefined;
  try {
    config = loadConfig(root);
    add('ok', 'Configuration', `valid. Limits: ${config.limits.maxDurationMinutes} min, ${config.limits.maxAttemptsPerRequirement} attempts per requirement, ${config.limits.maxChangedFiles} files.`);
    add('info', 'Protected paths', config.protectedPaths.join(', '));
    add('info', 'Allowed paths', config.allowedPaths.length > 0 ? config.allowedPaths.join(', ') : 'the whole repository, except protected paths');
  } catch (err) {
    add('fail', 'Configuration', err instanceof ConfigError ? err.message : String(err), 'Fix .codebymorning/config.json or delete it to use the defaults.');
  }

  const detection = detect(root);
  const checks = config && config.checks.length > 0 ? config.checks : detection.checks;
  add(detection.stack.length > 0 ? 'ok' : 'warn', 'Stack', detection.stack.join(', ') || 'not recognised');
  if (checks.length > 0) {
    add('ok', 'Checks', checks.map((c) => c.command).join(' ; '));
  } else {
    add(
      'warn',
      'Checks',
      'No build or test command was detected, so work cannot be verified automatically.',
      'Add checks to .codebymorning/config.json, for example: cbm config set checks \'[{"kind":"test","command":"make test"}]\'',
    );
  }
  for (const note of detection.notes) add('warn', 'Note', note);
  if (detection.instructionFiles.length > 0) add('info', 'Repository instructions', detection.instructionFiles.join(', '));
  if (detection.ciFiles.length > 0) add('info', 'CI configuration', detection.ciFiles.join(', '));

  for (const id of listSessionIds(root).slice(0, 5)) {
    const store = new SessionStore(root, id);
    if (store.isRunning()) add('warn', 'Running session', `${id} is running now.`, 'Watch it with "cbm status" or stop it with "cbm stop".');
  }

  if (provider) await providerItems(provider, add, config);

  const gh = await run('gh', ['--version'], { timeoutMs: 10_000 });
  add(gh.exitCode === 0 ? 'ok' : 'info', 'GitHub CLI', gh.exitCode === 0 ? (gh.stdout.split('\n')[0] ?? 'installed') : 'not installed (only needed for "cbm pr --create")');

  add('info', 'While you are away', 'The session runs only while this computer is on, awake and online. Turn off sleep for the night.');
  return { items, ready: !items.some((i) => i.level === 'fail'), repoRoot: root, detection, ...(config ? { config } : {}) };
}

async function providerItems(provider: Provider, add: (level: Level, label: string, detail: string, fix?: string) => void, config?: Config): Promise<void> {
  const health = await provider.health(config ? { plannedMinutes: config.limits.maxDurationMinutes } : {});
  add(
    health.available ? 'ok' : 'fail',
    'AI assistant',
    `${provider.name}${health.version ? ` ${health.version}` : ''}: ${health.detail}`,
    health.available ? undefined : 'Install and sign in to Claude Code, then run "cbm doctor" again.',
  );
  if (health.auth) {
    const auth = health.auth;
    if (auth.state === 'signed_in') add('ok', 'Sign-in', auth.detail);
    else if (auth.state === 'signed_out') add('fail', 'Sign-in', auth.detail, SIGN_IN_FIX);
    else add('warn', 'Sign-in', auth.detail, UNKNOWN_AUTH_FIX);
    for (const warning of auth.warnings) add('warn', 'Sign-in', warning);
  }
  if (provider.name === 'claude-code') {
    const present = BILLING_ENV_VARS.filter((name) => process.env[name]);
    if (present.length > 0) {
      add(
        config?.provider.allowApiBilling ? 'warn' : 'ok',
        'Billing',
        config?.provider.allowApiBilling
          ? `${present.join(', ')} is set and provider.allowApiBilling is on, so sessions will be billed to the API.`
          : `${present.join(', ')} is set in this shell. CodeByMorning removes it for the agent so your subscription login is used, not metered API billing.`,
      );
    } else {
      add('ok', 'Billing', 'No API key in this shell; the agent uses your Claude Code login.');
    }
  }
}
