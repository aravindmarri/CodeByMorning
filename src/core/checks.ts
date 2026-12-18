import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scrubEnv } from '../util/env.js';
import { ensureDir } from '../util/fs.js';
import { runShell } from '../util/proc.js';
import { redact } from '../util/redact.js';
import { stripAnsi } from '../util/term.js';
import { nowIso } from '../util/time.js';
import type { CheckRun, CheckSpec, TestCounts } from './types.js';

function sumMatches(text: string, regex: RegExp, group = 1): number | undefined {
  let total: number | undefined;
  for (const match of text.matchAll(regex)) {
    total = (total ?? 0) + Number(match[group]);
  }
  return total;
}

function names(text: string, regex: RegExp): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(regex)) {
    const name = (match[1] ?? '').trim();
    if (name) found.add(name);
  }
  return [...found];
}

type Parser = (text: string) => TestCounts | undefined;

const counts = (passed: number, failed: number, skipped: number, failedNames: string[]): TestCounts => ({
  passed,
  failed,
  skipped,
  total: passed + failed + skipped,
  failedNames: failedNames.slice(0, 200),
});

/** node:test, in both the spec and TAP reporters. */
const nodeTest: Parser = (text) => {
  const pass = sumMatches(text, /^(?:#|ℹ)\s+pass\s+(\d+)\s*$/gm);
  const fail = sumMatches(text, /^(?:#|ℹ)\s+fail\s+(\d+)\s*$/gm);
  if (pass === undefined || fail === undefined) return undefined;
  const skipped = (sumMatches(text, /^(?:#|ℹ)\s+skipped\s+(\d+)\s*$/gm) ?? 0) + (sumMatches(text, /^(?:#|ℹ)\s+todo\s+(\d+)\s*$/gm) ?? 0);
  const failed = [...names(text, /^\s*✖\s+(.+?)(?:\s+\(\d[\d.]*m?s\))?\s*$/gm), ...names(text, /^\s*not ok \d+ - (.+?)\s*$/gm)];
  return counts(
    pass,
    fail,
    skipped,
    [...new Set(failed)].filter((n) => !/\.(c|m)?[jt]sx?$/.test(n) && !n.endsWith(':')),
  );
};

const jest: Parser = (text) => {
  const line = /^Tests:\s+(.+)$/m.exec(text)?.[1];
  if (!line || !/\btotal\b/.test(line)) return undefined;
  const pick = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(line)?.[1] ?? 0);
  return counts(pick('passed'), pick('failed'), pick('skipped') + pick('todo'), names(text, /^\s*●\s+(.+?)\s*$/gm));
};

const vitest: Parser = (text) => {
  const line = /^\s*Tests\s+(.+\(\d+\))\s*$/m.exec(text)?.[1];
  if (!line) return undefined;
  const pick = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(line)?.[1] ?? 0);
  return counts(pick('passed'), pick('failed'), pick('skipped') + pick('todo'), names(text, /^\s*(?:FAIL|×)\s+(.+?)(?:\s+\d+m?s)?\s*$/gm));
};

const pytest: Parser = (text) => {
  const line = /^=+ (.*\b(?:passed|failed|error|errors|skipped)\b.*) in [\d.]+s.*=+\s*$/m.exec(text)?.[1];
  if (!line) return undefined;
  const pick = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(line)?.[1] ?? 0);
  return counts(pick('passed'), pick('failed') + pick('errors?'), pick('skipped') + pick('xfailed'), names(text, /^(?:FAILED|ERROR) (\S+)/gm));
};

const dotnet: Parser = (text) => {
  const classic = [...text.matchAll(/Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+),\s*Total:\s*(\d+)/g)];
  const modern = [...text.matchAll(/total:\s*(\d+)[,;]\s*failed:\s*(\d+)[,;]\s*succeeded:\s*(\d+)[,;]\s*skipped:\s*(\d+)/gi)];
  if (classic.length === 0 && modern.length === 0) return undefined;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  if (modern.length > 0) {
    // The modern terminal logger prints one overall summary; take the last one.
    const last = modern[modern.length - 1] as RegExpMatchArray;
    failed = Number(last[2]);
    passed = Number(last[3]);
    skipped = Number(last[4]);
  } else {
    for (const m of classic) {
      failed += Number(m[1]);
      passed += Number(m[2]);
      skipped += Number(m[3]);
    }
  }
  const failedNames = [...names(text, /^\s*Failed\s+([\w.<>,`+]+(?:\([^)]*\))?)\s+\[/gm), ...names(text, /^\s*failed\s+([\w.<>,`+]+(?:\([^)]*\))?)\s+\(/gm)];
  return counts(passed, failed, skipped, [...new Set(failedNames)]);
};

const goTest: Parser = (text) => {
  const pass = [...text.matchAll(/^\s*--- PASS: /gm)].length;
  const fail = names(text, /^\s*--- FAIL: (\S+)/gm);
  const skip = [...text.matchAll(/^\s*--- SKIP: /gm)].length;
  const okPackages = [...text.matchAll(/^ok\s+\S+/gm)].length;
  const failPackages = names(text, /^FAIL\s+(\S+)\s+[\d.]+s/gm);
  if (pass + fail.length + skip === 0) {
    if (okPackages + failPackages.length === 0) return undefined;
    // Without -v only package results are visible; count packages and say so through the names.
    return counts(okPackages, failPackages.length, 0, failPackages);
  }
  return counts(pass, fail.length, skip, fail);
};

const cargo: Parser = (text) => {
  const results = [...text.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/g)];
  if (results.length === 0) return undefined;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const m of results) {
    passed += Number(m[1]);
    failed += Number(m[2]);
    skipped += Number(m[3]);
  }
  return counts(passed, failed, skipped, names(text, /^test (\S+) \.\.\. FAILED/gm));
};

const mocha: Parser = (text) => {
  const passing = /^\s*(\d+) passing/m.exec(text);
  if (!passing) return undefined;
  const failing = Number(/^\s*(\d+) failing/m.exec(text)?.[1] ?? 0);
  const pending = Number(/^\s*(\d+) pending/m.exec(text)?.[1] ?? 0);
  return counts(Number(passing[1]), failing, pending, names(text, /^\s*\d+\) (.+?)\s*$/gm));
};

const maven: Parser = (text) => {
  const all = [...text.matchAll(/Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)\s*$/gm)];
  const last = all[all.length - 1];
  if (!last) return undefined;
  const failed = Number(last[2]) + Number(last[3]);
  const skipped = Number(last[4]);
  return counts(Number(last[1]) - failed - skipped, failed, skipped, names(text, /^\[ERROR\]\s+(\S+)\s+--\s+Time elapsed/gm));
};

const PARSERS: Parser[] = [nodeTest, jest, vitest, pytest, dotnet, cargo, maven, mocha, goTest];

/** Best-effort extraction of test counts from a runner's output. Returns undefined when nothing is recognised. */
export function parseTestOutput(raw: string): TestCounts | undefined {
  const text = stripAnsi(raw).replace(/\r/g, '');
  for (const parser of PARSERS) {
    const result = parser(text);
    if (result) return result;
  }
  return undefined;
}

const MISSING_TOOL = /is not recognized as an internal or external command|command not found|not found\s*$|No such file or directory|ENOENT/im;

export interface RunCheckOptions {
  cwd: string;
  phase: CheckRun['phase'];
  /** Directory that receives the log file. */
  evidenceDir: string;
  /** Prefix for the log file name. */
  label: string;
  defaultTimeoutSec: number;
  env?: NodeJS.ProcessEnv;
  /** Credential-looking variables that should still reach the command. */
  keepEnv?: readonly string[];
}

export async function runCheck(spec: CheckSpec, options: RunCheckOptions): Promise<CheckRun> {
  const base = scrubEnv(options.env ?? process.env, options.keepEnv);
  // A check must behave the same whether or not CodeByMorning itself was started from inside a test runner.
  delete base.NODE_TEST_CONTEXT;
  const result = await runShell(spec.command, {
    cwd: options.cwd,
    timeoutMs: (spec.timeoutSec ?? options.defaultTimeoutSec) * 1000,
    env: { ...base, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  ensureDir(options.evidenceDir);
  const logName = `${options.label}-${spec.id}.log`.replace(/[^\w.-]+/g, '_');
  const header = `$ ${spec.command}\n# cwd: ${options.cwd}\n# exit: ${result.exitCode ?? 'none'}${result.timedOut ? ' (timed out)' : ''}\n# duration: ${result.durationMs}ms\n\n`;
  writeFileSync(join(options.evidenceDir, logName), redact(header + stripAnsi(result.output)), 'utf8');
  const tests = spec.kind === 'test' || spec.kind === 'custom' ? parseTestOutput(result.output) : undefined;
  const passed = result.exitCode === 0 && !result.timedOut;
  const unavailable =
    result.spawnError ?? (!passed && (result.exitCode === 127 || result.exitCode === 9009 || (result.output.length < 600 && MISSING_TOOL.test(result.output))) ? firstLine(result.output) : undefined);
  return {
    checkId: spec.id,
    name: spec.name,
    kind: spec.kind,
    command: spec.command,
    phase: options.phase,
    at: nowIso(),
    exitCode: result.exitCode,
    passed,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    logFile: `evidence/${logName}`,
    ...(tests ? { tests } : {}),
    ...(unavailable ? { unavailable } : {}),
  };
}

function firstLine(text: string): string {
  return (
    stripAnsi(text)
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0)
      ?.slice(0, 200) ?? 'the command could not be started'
  );
}

export interface Regression {
  checkId: string;
  name: string;
  /** `broke` means it passed at baseline and fails now. `new-failures` means it failed before but more tests fail now. */
  kind: 'broke' | 'new-failures' | 'fewer-tests';
  detail: string;
  newFailures: string[];
}

/** Compare a later run of the checks with the baseline to separate new problems from pre-existing ones. */
export function compareWithBaseline(baseline: CheckRun[], current: CheckRun[]): Regression[] {
  const regressions: Regression[] = [];
  for (const run of current) {
    const before = baseline.find((b) => b.checkId === run.checkId);
    if (!before) continue;
    const beforeFailed = new Set(before.tests?.failedNames ?? []);
    const newFailures = (run.tests?.failedNames ?? []).filter((n) => !beforeFailed.has(n));
    if (before.passed && !run.passed) {
      regressions.push({
        checkId: run.checkId,
        name: run.name,
        kind: 'broke',
        detail: run.timedOut ? `${run.name} passed before the session and now times out.` : `${run.name} passed before the session and now fails.`,
        newFailures,
      });
    } else if (!before.passed && !run.passed) {
      const moreFailing = (run.tests?.failed ?? 0) > (before.tests?.failed ?? Number.POSITIVE_INFINITY);
      if (newFailures.length > 0 || moreFailing) {
        regressions.push({
          checkId: run.checkId,
          name: run.name,
          kind: 'new-failures',
          detail: `${run.name} was already failing, and now has failures that were not there before.`,
          newFailures,
        });
      }
    }
    if (before.tests && run.tests && run.tests.total < before.tests.total) {
      regressions.push({
        checkId: run.checkId,
        name: run.name,
        kind: 'fewer-tests',
        detail: `${run.name} ran ${run.tests.total} tests; ${before.tests.total} ran before the session.`,
        newFailures: [],
      });
    }
  }
  return regressions;
}

/** Only these characters may appear in a planned verification command. Everything a shell could expand or chain is left out. */
const SAFE_COMMAND = /^[A-Za-z0-9 _.\/\\:=@,+\-*[\]"~]+$/;

/** Long flags that make a runner or interpreter load or execute something other than the project's own tests. */
const DENIED_LONG_FLAGS = new Set([
  '--import',
  '--require',
  '--eval',
  '--print',
  '--loader',
  '--experimental-loader',
  '--config',
  '--prefix',
  '--exec',
  '--inspect',
  '--inspect-brk',
  '--env-file',
  '--rootdir',
  '--settings',
  '--logger',
  '--collect',
  '--test-adapter-path',
  '--override-ini',
  '--confcutdir',
  '--basetemp',
  '--manifest-path',
  '--target-dir',
  '--globalsetup',
  '--setupfiles',
  '--watch',
]);

/** Short flags with the same effect (-r module, -e code, -p plugin, -c file, -o override), including joined forms such as -r./x.js. */
const DENIED_SHORT_FLAG = /^-[repco]/;

/**
 * Split a command into arguments the way both sh and cmd.exe will, or return
 * undefined when they could disagree. Only whole-argument double quotes around
 * plain text are accepted; anything else is a parser differential waiting to happen.
 */
function tokenize(command: string): string[] | undefined {
  const tokens: string[] = [];
  for (const part of command.match(/"[^"]*"|[^\s"]+|"/g) ?? []) {
    if (part.startsWith('"')) {
      if (part.length < 2 || !/^"[A-Za-z0-9 _.,\-]*"$/.test(part)) return undefined;
      tokens.push(part.slice(1, -1));
    } else {
      tokens.push(part);
    }
  }
  // A quote glued to other text (--imp"ort", a"b"c) would not survive the split above unchanged.
  if (tokens.join(' ').length !== command.replace(/"/g, '').length) return undefined;
  return tokens;
}

function outsideProject(value: string): boolean {
  return /^(?:[\\/]|~|[A-Za-z]:|\.\.(?:[\\/]|$))/.test(value) || /[\\/]\.\.(?:[\\/]|$)/.test(value) || /:[\\/]{2}|^file:/i.test(value);
}

/**
 * Decide whether the engine may run a verification command proposed by a plan.
 *
 * A plan can be steered by untrusted repository content, so its commands are
 * held to a narrow shape: start with an authorised prefix, use only plain
 * characters (no operators, variable expansion or escapes), avoid flags that
 * redirect what gets executed, and stay inside the project. A command that is
 * exactly one of the authorised entries (a check the developer configured) is
 * trusted as written.
 *
 * This narrows what a plan can ask for. It is not a sandbox: a project's test
 * command runs the project's code, including code written during the session.
 */
export function commandAllowed(command: string, allowedPrefixes: readonly string[]): { allowed: boolean; reason?: string } {
  const trimmed = command.trim();
  if (trimmed === '') return { allowed: false, reason: 'the command is empty' };
  const normalized = trimmed.replace(/\s+/g, ' ');
  const prefixes = allowedPrefixes.map((p) => p.trim().replace(/\s+/g, ' ')).filter((p) => p !== '');
  if (prefixes.includes(normalized)) return { allowed: true };
  if (!SAFE_COMMAND.test(trimmed)) {
    return { allowed: false, reason: "it contains characters a shell could expand or chain (such as ; & | < > $ % ^ ` ' or parentheses)" };
  }
  const prefix = prefixes.find((p) => normalized.startsWith(`${p} `));
  if (!prefix) return { allowed: false, reason: 'it does not start with an authorised command' };
  const tokens = tokenize(normalized.slice(prefix.length + 1));
  if (!tokens) return { allowed: false, reason: 'it uses quotes in a way different shells read differently' };
  for (const token of tokens) {
    const eq = token.indexOf('=');
    const name = (eq === -1 ? token : token.slice(0, eq)).toLowerCase();
    const values = eq === -1 ? [token] : [token.slice(eq + 1)];
    if (name.startsWith('--') ? DENIED_LONG_FLAGS.has(name) : name.startsWith('-') && name !== '-' && DENIED_SHORT_FLAG.test(name)) {
      return { allowed: false, reason: 'it uses a flag that changes what code gets loaded or executed' };
    }
    if (values.some(outsideProject)) return { allowed: false, reason: 'it refers to a path outside the project' };
  }
  return { allowed: true };
}

/** Prefixes that are safe to run because they are the project's own test and build entry points. */
export function defaultAllowedCommands(checks: CheckSpec[], stack: string[]): string[] {
  const prefixes = new Set<string>(checks.map((c) => c.command));
  const has = (name: string) => stack.some((s) => s.startsWith(name));
  if (has('JavaScript') || has('TypeScript')) {
    for (const p of ['npm test', 'npm run', 'pnpm test', 'pnpm run', 'yarn test', 'yarn run', 'node --test', 'npx vitest', 'npx jest', 'npx tsc', 'npx playwright test']) prefixes.add(p);
  }
  if (has('.NET')) for (const p of ['dotnet test', 'dotnet build']) prefixes.add(p);
  if (has('Python')) for (const p of ['python -m pytest', 'pytest', 'python -m unittest', 'ruff check', 'mypy']) prefixes.add(p);
  if (has('Go')) for (const p of ['go test', 'go build', 'go vet']) prefixes.add(p);
  if (has('Rust')) for (const p of ['cargo test', 'cargo build', 'cargo check', 'cargo clippy']) prefixes.add(p);
  if (has('Java')) for (const p of ['mvn -q test', 'mvn test', './gradlew test', 'gradle test', 'gradlew.bat test']) prefixes.add(p);
  if (has('Swift')) for (const p of ['swift test', 'swift build']) prefixes.add(p);
  return [...prefixes];
}
