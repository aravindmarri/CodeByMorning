import { type ChildProcess, spawn, spawnSync } from 'node:child_process';

export interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** stdout and stderr interleaved in arrival order. */
  output: string;
  timedOut: boolean;
  durationMs: number;
  /** Set when the process could not be started at all. */
  spawnError?: string;
  /** True when part of stdout was dropped because it was longer than the cap; `stdout` then holds its start and end only. */
  stdoutTruncated?: boolean;
  /** When stdout was truncated: the kept start and end, without the marker `stdout` puts between them. */
  stdoutParts?: { head: string; tail: string };
  /** True when part of stderr was dropped. */
  stderrTruncated?: boolean;
  /** True when part of the interleaved output was dropped. */
  outputTruncated?: boolean;
  /** The lines of stdout and stderr that `keepLines` accepted, in arrival order, joined by "\n". */
  lines?: string;
  /** True when more lines were accepted than fit within the cap, so some of `lines` were dropped. */
  linesTruncated?: boolean;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  input?: string;
  /** Run through the platform shell. Needed for command strings such as "npm test". */
  shell?: boolean;
  /**
   * Cap, in characters, on each of stdout, stderr, output and lines. Only the start and the end
   * are kept while the process runs, so memory stays bounded however much it prints.
   */
  maxOutputBytes?: number;
  /**
   * Lines (of stdout and stderr, seen whole as they stream) to keep in `lines` even when they fall
   * in the part of the output that is dropped. A line is tested without its line ending; at most
   * its first 16,384 characters are tested and kept.
   */
  keepLines?: (line: string) => boolean;
  /** Lets a caller cancel the process (used by `cbm stop` and deadlines). */
  onSpawn?: (child: ChildProcess) => void;
}

const DEFAULT_MAX_OUTPUT = 2_000_000;

const MAX_LINE = 16_384;
/** How long a process that was asked to stop may take before it is killed outright. */
const KILL_GRACE_MS = 2000;

/**
 * Stop a process and everything it started. On Windows the whole tree is ended at once. Elsewhere
 * the process group gets `signal`; the group is signalled even after its leader has exited, because
 * a shell's children can outlive it and keep the output pipes open.
 */
export function killTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (child.pid === undefined) return;
  const exited = child.exitCode !== null || child.signalCode !== null;
  try {
    if (process.platform === 'win32') {
      if (exited) return;
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      try {
        process.kill(-child.pid, signal);
      } catch {
        if (!exited) child.kill(signal);
      }
    }
  } catch {
    // The process may already be gone.
  }
}

/** A string cut so that it neither starts nor ends in the middle of a surrogate pair. */
function wholeCharacters(text: string, start: boolean, end: boolean): string {
  let from = 0;
  let to = text.length;
  if (start && to > 0 && /[\udc00-\udfff]/.test(text[0] as string)) from = 1;
  if (end && to > from && /[\ud800-\udbff]/.test(text[to - 1] as string)) to -= 1;
  return text.slice(from, to);
}

/**
 * Text kept from a stream as it arrives: its first and last characters, never more than `max` of
 * them in all (plus at most one chunk while it is being trimmed). The middle is dropped as it goes,
 * so a process that prints gigabytes costs no more memory than one that prints `max` characters.
 */
export class BoundedText {
  private head = '';
  private readonly tail: string[] = [];
  private tailLength = 0;
  /** Pieces at the start of `tail` that have already been dropped. */
  private dropped = 0;
  private seen = 0;
  private readonly headMax: number;
  private readonly tailMax: number;

  /** With `lines`, a cut always falls at a line break, so no partial line is kept at either side of it. */
  constructor(
    max: number,
    private readonly lines = false,
  ) {
    this.tailMax = Math.floor(Math.max(0, max) / 2);
    this.headMax = Math.max(0, max) - this.tailMax;
  }

  get truncated(): boolean {
    return this.seen > this.headMax + this.tailMax;
  }

  push(chunk: string): void {
    if (chunk === '') return;
    this.seen += chunk.length;
    let rest = chunk;
    if (this.head.length < this.headMax) {
      const take = rest.slice(0, this.headMax - this.head.length);
      this.head += take;
      rest = rest.slice(take.length);
    }
    if (rest === '' || this.tailMax === 0) return;
    this.tail.push(rest);
    this.tailLength += rest.length;
    while (this.tail.length - this.dropped > 1 && this.tailLength - (this.tail[this.dropped] as string).length >= this.tailMax) {
      this.tailLength -= (this.tail[this.dropped] as string).length;
      this.tail[this.dropped] = '';
      this.dropped++;
    }
    // Dropped slots are removed in batches; removing them one at a time would make many small pushes quadratic.
    if (this.dropped > 1024 && this.dropped * 2 > this.tail.length) {
      this.tail.splice(0, this.dropped);
      this.dropped = 0;
    }
  }

  text(): string {
    const parts = this.parts();
    if (!parts) return this.head + this.tail.join('');
    return `${parts.head}${parts.head === '' || parts.head.endsWith('\n') ? '' : '\n'}... [${parts.omitted} characters omitted] ...\n${parts.tail}`;
  }

  /** The kept start and end separately, or undefined when nothing was dropped. */
  parts(): { head: string; tail: string; omitted: number } | undefined {
    if (!this.truncated) return undefined;
    const tail = this.tail.slice(this.dropped).join('');
    let head = wholeCharacters(this.head, false, true);
    let end = wholeCharacters(tail.slice(-this.tailMax), true, false);
    if (this.lines) {
      head = head.slice(0, head.lastIndexOf('\n') + 1);
      const firstBreak = end.indexOf('\n');
      end = firstBreak === -1 ? '' : end.slice(firstBreak + 1);
    }
    return { head, tail: end, omitted: this.seen - head.length - end.length };
  }
}

/** Splits one stream into lines as it arrives and passes the ones `keep` accepts to `into`. */
class LineSieve {
  private partial = '';
  private overlong = false;

  constructor(
    private readonly keep: (line: string) => boolean,
    private readonly into: BoundedText,
  ) {}

  push(chunk: string): void {
    let start = 0;
    for (let nl = chunk.indexOf('\n'); nl !== -1; nl = chunk.indexOf('\n', start)) {
      this.add(chunk.slice(start, nl));
      this.line();
      start = nl + 1;
    }
    this.add(chunk.slice(start));
  }

  end(): void {
    if (this.partial !== '') this.line();
  }

  private add(text: string): void {
    if (this.overlong || text === '') return;
    this.partial += text;
    if (this.partial.length > MAX_LINE) {
      this.partial = wholeCharacters(this.partial.slice(0, MAX_LINE), false, true);
      this.overlong = true;
    }
  }

  private line(): void {
    const line = this.partial.endsWith('\r') ? this.partial.slice(0, -1) : this.partial;
    this.partial = '';
    this.overlong = false;
    if (this.keep(line)) this.into.push(`${line}\n`);
  }
}

export function run(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  const started = Date.now();
  const max = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
  return new Promise((resolve) => {
    const stdout = new BoundedText(max);
    const stderr = new BoundedText(max);
    const output = new BoundedText(max);
    const kept = options.keepLines ? new BoundedText(max, true) : undefined;
    const sieves = kept && options.keepLines ? [new LineSieve(options.keepLines, kept), new LineSieve(options.keepLines, kept)] : undefined;
    let timedOut = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    /** The process once started, so `finish` can let go of its streams. */
    const spawned: { child?: ChildProcess } = {};

    const finish = (exitCode: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const child = spawned.child;
      if (child) {
        // Nothing more is read once the result is settled; a stream a surviving grandchild still holds is let go.
        child.stdout?.removeAllListeners('data');
        child.stderr?.removeAllListeners('data');
        if (timedOut) {
          child.stdout?.destroy();
          child.stderr?.destroy();
        }
      }
      for (const sieve of sieves ?? []) sieve.end();
      const stdoutParts = stdout.parts();
      resolve({
        exitCode,
        stdout: stdout.text(),
        stderr: stderr.text(),
        output: output.text(),
        timedOut,
        durationMs: Date.now() - started,
        stdoutTruncated: stdout.truncated,
        ...(stdoutParts ? { stdoutParts: { head: stdoutParts.head, tail: stdoutParts.tail } } : {}),
        stderrTruncated: stderr.truncated,
        outputTruncated: output.truncated,
        ...(kept ? { lines: kept.text(), linesTruncated: kept.truncated } : {}),
        ...(spawnError ? { spawnError } : {}),
      });
    };

    let proc: ChildProcess;
    try {
      proc = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: options.shell ?? false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      finish(null, err instanceof Error ? err.message : String(err));
      return;
    }

    spawned.child = proc;
    options.onSpawn?.(proc);
    // setEncoding decodes UTF-8 across chunk boundaries, so a character is never split between two chunks.
    proc.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout.push(chunk);
      output.push(chunk);
      sieves?.[0]?.push(chunk);
    });
    proc.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr.push(chunk);
      output.push(chunk);
      sieves?.[1]?.push(chunk);
    });
    proc.stdout?.on('error', () => {});
    proc.stderr?.on('error', () => {});
    proc.on('error', (err) => finish(null, err.message));
    proc.on('close', (code) => finish(code));
    proc.stdin?.on('error', () => {});
    if (options.input !== undefined) proc.stdin?.write(options.input);
    proc.stdin?.end();

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killTree(proc);
        // A process that ignores the request to stop is killed outright.
        setTimeout(() => {
          if (!settled) killTree(proc, 'SIGKILL');
        }, KILL_GRACE_MS).unref();
        setTimeout(() => finish(null), KILL_GRACE_MS + 1000).unref();
      }, options.timeoutMs);
    }
  });
}

/** Run a command string through the platform shell. */
export function runShell(command: string, options: RunOptions = {}): Promise<RunResult> {
  return run(command, [], { ...options, shell: true });
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
