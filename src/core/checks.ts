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
  // TAP marks skipped and todo tests with a directive (an unescaped " # SKIP" or " # TODO"). The spec
  // reporter does not list those as failures, so neither does this; a literal "#" in a name is escaped.
  const tap = [...text.matchAll(/^\s*not ok \d+ - (.+?)\s*$/gm)]
    .map((m) => m[1] as string)
    .filter((name) => !/(?:^|[^\\])#\s*(?:TODO|SKIP)\b/i.test(name))
    .map((name) => name.replace(/\\([#\\])/g, '$1').trim())
    .filter((name) => name !== '');
  const failed = [...names(text, /^\s*✖\s+(.+?)(?:\s+\(\d[\d.]*m?s\))?\s*$/gm), ...tap];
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

/**
 * Every kind of line the parsers above read. Each parser works line by line, so parsing only these
 * lines gives the same result as parsing the whole output; they are collected while the command
 * runs, so a summary or a failing test's name is not lost in output too long to keep in full.
 */
const RESULT_LINE = new RegExp(
  [
    /^(?:#|ℹ)\s+(?:pass|fail|skipped|todo)\s+\d/,
    /^\s*not ok \d/,
    /^\s*(?:✖|●|×)\s/,
    /^\s*Tests:?\s/,
    /^\s*(?:FAIL|FAILED|ERROR)\s/,
    /^=+ .*\bin [\d.]+s/,
    /Failed:\s*\d+,\s*Passed:/,
    /total:\s*\d+[,;]\s*failed:/i,
    /^\s*[Ff]ailed\s/,
    /^\s*--- (?:PASS|FAIL|SKIP): /,
    /^ok\s/,
    /test result: /,
    /^test \S+ \.\.\. FAILED/,
    /^\s*\d+ (?:passing|failing|pending)/,
    /^\s*\d+\) /,
    /Tests run: \d+, Failures:/,
    /^\[ERROR\]\s/,
  ]
    .map((re) => re.source)
    .join('|'),
  'i',
);

/** True for a line of test-runner output that a summary or a failure could be read from. */
export function isResultLine(line: string): boolean {
  return RESULT_LINE.test(stripAnsi(line));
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
    keepLines: isResultLine,
  });
  ensureDir(options.evidenceDir);
  const logName = `${options.label}-${spec.id}.log`.replace(/[^\w.-]+/g, '_');
  const header = `$ ${spec.command}\n# cwd: ${options.cwd}\n# exit: ${result.exitCode ?? 'none'}${result.timedOut ? ' (timed out)' : ''}\n# duration: ${result.durationMs}ms\n${result.outputTruncated ? '# output: too long to keep in full; the middle is left out below\n' : ''}\n`;
  writeFileSync(join(options.evidenceDir, logName), redact(header + stripAnsi(result.output)), 'utf8');
  const readsTests = spec.kind === 'test' || spec.kind === 'custom';
  // Output too long to keep whole is parsed from the result lines collected while it streamed.
  const tests = readsTests ? parseTestOutput(result.outputTruncated ? (result.lines ?? '') : result.output) : undefined;
  const outputIncomplete = readsTests && Boolean(result.outputTruncated && result.linesTruncated);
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
    ...(outputIncomplete ? { outputIncomplete } : {}),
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
      // A run that stops reporting what the baseline reported is worse, even though no failing test can be named.
      const degraded =
        run.timedOut && !before.timedOut
          ? 'now times out'
          : run.unavailable !== undefined && before.unavailable === undefined
            ? 'can no longer be run'
            : before.tests !== undefined && run.tests === undefined
              ? 'no longer reports its test results'
              : undefined;
      if (newFailures.length > 0 || moreFailing) {
        regressions.push({
          checkId: run.checkId,
          name: run.name,
          kind: 'new-failures',
          detail: `${run.name} was already failing, and now has failures that were not there before.`,
          newFailures,
        });
      } else if (degraded) {
        regressions.push({
          checkId: run.checkId,
          name: run.name,
          kind: 'new-failures',
          detail: `${run.name} was already failing with readable results, and ${degraded}.`,
          newFailures: [],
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

/**
 * The only options a planned verification command may use: ones that select or
 * report on tests. Everything else (loaders, config files, settings, sources,
 * tool overrides) is refused, because a deny-list of dangerous options can never
 * be complete across every runner.
 */
const SAFE_OPTIONS = new Set([
  '--',
  '-t',
  '-k',
  '-g',
  '-q',
  '-v',
  '-x',
  '--filter',
  '--grep',
  '--test-name-pattern',
  '--testnamepattern',
  '--testpathpattern',
  '--run',
  '-run',
  '-count',
  '-short',
  '-race',
  '--verbose',
  '--quiet',
  '--silent',
  '--bail',
  '--nologo',
  '--no-build',
  '--no-restore',
  '--exact',
  '--nocapture',
  '--lib',
  '--tests',
]);

/** Options whose next argument is a test name or pattern rather than something to run. */
const VALUE_OPTIONS = new Set(['-t', '-k', '-g', '--filter', '--grep', '--test-name-pattern', '--testnamepattern', '--testpathpattern', '-run', '-count', '--tests']);

/** Build tools where an extra word is a goal or task to execute, so both options and words are held to their own short lists. */
const LIFECYCLE_TASKS = new Set(['test', 'verify', 'check', 'build', 'compile', 'clean', 'assemble', 'classes', 'testclasses', 'test-compile', 'integration-test']);
const RUNNER_RULES: Array<{ match: RegExp; options: Set<string>; tasks?: Set<string> }> = [
  { match: /^mvn(?: |$)/, options: new Set(['-q', '-dtest']), tasks: LIFECYCLE_TASKS },
  { match: /^(?:\.\/gradlew|gradlew\.bat|gradle)(?: |$)/, options: new Set(['-q', '--quiet', '--tests']), tasks: LIFECYCLE_TASKS },
  { match: /^dotnet(?: |$)/, options: new Set(['--filter', '--nologo', '--no-build', '--no-restore', '--verbose', '--quiet']) },
];

/** `npm run`, `pnpm run` and `yarn run` execute whatever script is named next, so the name itself has to be vetted. */
const SCRIPT_RUNNER = /^(?:npm|pnpm|yarn) run$/;
const SAFE_SCRIPT = /^(?:tests?|specs?|unit|e2e|integration|lint|typecheck|type-check|tsc|types|check|build|compile|verify|format|fmt|coverage)(?:[:._-][a-z0-9]+)*$/i;

/** Words that name an action with effects outside the worktree. Never accepted as a script, goal, task or bare argument. */
const RISKY_WORD = /deploy|publish|release|push|migrat|reset|destroy|upload|rollback/i;
const TEST_PATH = /(?:^|[\\/._-])(?:tests?|specs?|__tests__|e2e)(?:[\\/._-]|$)/i;

/** True for command prefixes where anything after the prefix selects what gets executed, so no free-form arguments may follow. */
export function takesNoFreeArguments(prefix: string): boolean {
  const normalized = prefix.trim().replace(/\s+/g, ' ');
  return SCRIPT_RUNNER.test(normalized) || RUNNER_RULES.some((rule) => rule.tasks !== undefined && rule.match.test(normalized));
}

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
 * characters (no operators, variable expansion or escapes), use only options
 * that select tests, and stay inside the project. A command that is
 * exactly one of the authorised entries (a check the developer configured) is
 * trusted as written.
 *
 * This narrows what a plan can ask for. It is not a sandbox: a project's test
 * command runs the project's code, including code written during the session.
 */
export function commandAllowed(command: string, allowedPrefixes: readonly string[]): { allowed: boolean; reason?: string } {
  const trimmed = command.trim();
  if (trimmed === '') return { allowed: false, reason: 'the command is empty' };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: line breaks and control characters are exactly what is refused here.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { allowed: false, reason: 'it contains a line break or control character' };
  const normalized = trimmed.replace(/ +/g, ' ');
  const prefixes = allowedPrefixes.map((p) => p.trim().replace(/\s+/g, ' ')).filter((p) => p !== '');
  if (prefixes.includes(normalized) && !SCRIPT_RUNNER.test(normalized)) return { allowed: true };
  if (!SAFE_COMMAND.test(trimmed)) {
    return { allowed: false, reason: "it contains characters a shell could expand or chain (such as ; & | < > $ % ^ ` ' or parentheses)" };
  }
  // The longest match decides, so "npm run lint" is read as that check and not as "npm run" plus a script name.
  const prefix = prefixes.filter((p) => normalized.startsWith(`${p} `)).sort((a, b) => b.length - a.length)[0];
  if (!prefix) return { allowed: false, reason: 'it does not start with an authorised command' };
  const tokens = tokenize(normalized.slice(prefix.length + 1));
  if (!tokens) return { allowed: false, reason: 'it uses quotes in a way different shells read differently' };
  const runner = RUNNER_RULES.find((rule) => rule.match.test(prefix));
  const options = runner?.options ?? SAFE_OPTIONS;
  let rest = tokens;
  if (SCRIPT_RUNNER.test(prefix)) {
    const script = tokens[0] ?? '';
    const isProjectCheck = prefixes.includes(`${prefix} ${script}`);
    if (!isProjectCheck && (!SAFE_SCRIPT.test(script) || RISKY_WORD.test(script))) {
      return { allowed: false, reason: `it runs a package script (${script || 'none named'}) that is neither one of the project's checks nor named like a test, lint, type-check or build script` };
    }
    rest = tokens.slice(1);
  }
  let valueExpected = false;
  for (const token of rest) {
    if (token.startsWith('@')) return { allowed: false, reason: 'it passes an argument starting with "@", which build tools read as a file of further options' };
    if (token.startsWith('-')) {
      const name = token.split(/[=:]/)[0] as string;
      if (!options.has(name.toLowerCase())) {
        return { allowed: false, reason: `it uses an option (${name}) that is not on the short list of test-selection options` };
      }
    }
    // Check every part of the argument, so a path cannot hide behind "=", ":", "," or "@".
    if (outsideProject(token) || token.split(/[=:,@]/).some(outsideProject)) return { allowed: false, reason: 'it refers to a path outside the project' };
    if (token.startsWith('-')) {
      const name = (token.split('=')[0] as string).toLowerCase();
      if (name.includes(':')) return { allowed: false, reason: `it joins a value to an option with ":" (${token}), which some build tools read as a target to run` };
      valueExpected = VALUE_OPTIONS.has(name) && !token.includes('=');
      continue;
    }
    const isOptionValue = valueExpected;
    valueExpected = false;
    if (isOptionValue) continue;
    if (runner?.tasks && !runner.tasks.has(token.toLowerCase())) {
      return { allowed: false, reason: `it adds a goal or task (${token}) beyond testing and building` };
    }
    if (RISKY_WORD.test(token) && !TEST_PATH.test(token)) {
      return { allowed: false, reason: `it names something (${token}) that sounds like a deploy, publish, release or data-changing action` };
    }
  }
  return { allowed: true };
}

/**
 * The Bash permission patterns an implementing agent gets for the session's commands. A test runner may
 * take arguments. A build tool whose arguments are goals or tasks is allowed in its exact form only, and a
 * bare script runner not at all: the scripts the project uses as checks are already listed by name.
 */
export function agentBashPatterns(allowedCommands: readonly string[]): string[] {
  const patterns: string[] = [];
  for (const command of allowedCommands) {
    const normalized = command.trim().replace(/\s+/g, ' ');
    if (normalized === '' || SCRIPT_RUNNER.test(normalized)) continue;
    patterns.push(`Bash(${normalized})`);
    if (!takesNoFreeArguments(normalized)) patterns.push(`Bash(${normalized} *)`);
  }
  return patterns;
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
