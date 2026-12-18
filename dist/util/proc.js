import { spawn, spawnSync } from 'node:child_process';
const DEFAULT_MAX_OUTPUT = 2_000_000;
const MAX_LINE = 16_384;
/** How long a process that was asked to stop may take before it is killed outright. */
const KILL_GRACE_MS = 2000;
/**
 * Stop a process and everything it started. On Windows the whole tree is ended at once. Elsewhere
 * the process group gets `signal`; the group is signalled even after its leader has exited, because
 * a shell's children can outlive it and keep the output pipes open.
 */
export function killTree(child, signal = 'SIGTERM') {
    if (child.pid === undefined)
        return;
    const exited = child.exitCode !== null || child.signalCode !== null;
    try {
        if (process.platform === 'win32') {
            if (exited)
                return;
            spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        }
        else {
            try {
                process.kill(-child.pid, signal);
            }
            catch {
                if (!exited)
                    child.kill(signal);
            }
        }
    }
    catch {
        // The process may already be gone.
    }
}
/** A string cut so that it neither starts nor ends in the middle of a surrogate pair. */
function wholeCharacters(text, start, end) {
    let from = 0;
    let to = text.length;
    if (start && to > 0 && /[\udc00-\udfff]/.test(text[0]))
        from = 1;
    if (end && to > from && /[\ud800-\udbff]/.test(text[to - 1]))
        to -= 1;
    return text.slice(from, to);
}
/**
 * Text kept from a stream as it arrives: its first and last characters, never more than `max` of
 * them in all (plus at most one chunk while it is being trimmed). The middle is dropped as it goes,
 * so a process that prints gigabytes costs no more memory than one that prints `max` characters.
 */
export class BoundedText {
    lines;
    head = '';
    tail = [];
    tailLength = 0;
    /** Pieces at the start of `tail` that have already been dropped. */
    dropped = 0;
    seen = 0;
    headMax;
    tailMax;
    /** With `lines`, a cut always falls at a line break, so no partial line is kept at either side of it. */
    constructor(max, lines = false) {
        this.lines = lines;
        this.tailMax = Math.floor(Math.max(0, max) / 2);
        this.headMax = Math.max(0, max) - this.tailMax;
    }
    get truncated() {
        return this.seen > this.headMax + this.tailMax;
    }
    push(chunk) {
        if (chunk === '')
            return;
        this.seen += chunk.length;
        let rest = chunk;
        if (this.head.length < this.headMax) {
            const take = rest.slice(0, this.headMax - this.head.length);
            this.head += take;
            rest = rest.slice(take.length);
        }
        if (rest === '' || this.tailMax === 0)
            return;
        this.tail.push(rest);
        this.tailLength += rest.length;
        while (this.tail.length - this.dropped > 1 && this.tailLength - this.tail[this.dropped].length >= this.tailMax) {
            this.tailLength -= this.tail[this.dropped].length;
            this.tail[this.dropped] = '';
            this.dropped++;
        }
        // Dropped slots are removed in batches; removing them one at a time would make many small pushes quadratic.
        if (this.dropped > 1024 && this.dropped * 2 > this.tail.length) {
            this.tail.splice(0, this.dropped);
            this.dropped = 0;
        }
    }
    text() {
        const parts = this.parts();
        if (!parts)
            return this.head + this.tail.join('');
        return `${parts.head}${parts.head === '' || parts.head.endsWith('\n') ? '' : '\n'}... [${parts.omitted} characters omitted] ...\n${parts.tail}`;
    }
    /** The kept start and end separately, or undefined when nothing was dropped. */
    parts() {
        if (!this.truncated)
            return undefined;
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
    keep;
    into;
    partial = '';
    overlong = false;
    constructor(keep, into) {
        this.keep = keep;
        this.into = into;
    }
    push(chunk) {
        let start = 0;
        for (let nl = chunk.indexOf('\n'); nl !== -1; nl = chunk.indexOf('\n', start)) {
            this.add(chunk.slice(start, nl));
            this.line();
            start = nl + 1;
        }
        this.add(chunk.slice(start));
    }
    end() {
        if (this.partial !== '')
            this.line();
    }
    add(text) {
        if (this.overlong || text === '')
            return;
        this.partial += text;
        if (this.partial.length > MAX_LINE) {
            this.partial = wholeCharacters(this.partial.slice(0, MAX_LINE), false, true);
            this.overlong = true;
        }
    }
    line() {
        const line = this.partial.endsWith('\r') ? this.partial.slice(0, -1) : this.partial;
        this.partial = '';
        this.overlong = false;
        if (this.keep(line))
            this.into.push(`${line}\n`);
    }
}
export function run(command, args, options = {}) {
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
        let timer;
        /** The process once started, so `finish` can let go of its streams. */
        const spawned = {};
        const finish = (exitCode, spawnError) => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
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
            for (const sieve of sieves ?? [])
                sieve.end();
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
        let proc;
        try {
            proc = spawn(command, args, {
                cwd: options.cwd,
                env: options.env ?? process.env,
                shell: options.shell ?? false,
                windowsHide: true,
                detached: process.platform !== 'win32',
                stdio: ['pipe', 'pipe', 'pipe'],
            });
        }
        catch (err) {
            finish(null, err instanceof Error ? err.message : String(err));
            return;
        }
        spawned.child = proc;
        options.onSpawn?.(proc);
        // setEncoding decodes UTF-8 across chunk boundaries, so a character is never split between two chunks.
        proc.stdout?.setEncoding('utf8').on('data', (chunk) => {
            stdout.push(chunk);
            output.push(chunk);
            sieves?.[0]?.push(chunk);
        });
        proc.stderr?.setEncoding('utf8').on('data', (chunk) => {
            stderr.push(chunk);
            output.push(chunk);
            sieves?.[1]?.push(chunk);
        });
        proc.stdout?.on('error', () => { });
        proc.stderr?.on('error', () => { });
        proc.on('error', (err) => finish(null, err.message));
        proc.on('close', (code) => finish(code));
        proc.stdin?.on('error', () => { });
        if (options.input !== undefined)
            proc.stdin?.write(options.input);
        proc.stdin?.end();
        if (options.timeoutMs && options.timeoutMs > 0) {
            timer = setTimeout(() => {
                timedOut = true;
                killTree(proc);
                // A process that ignores the request to stop is killed outright.
                setTimeout(() => {
                    if (!settled)
                        killTree(proc, 'SIGKILL');
                }, KILL_GRACE_MS).unref();
                setTimeout(() => finish(null), KILL_GRACE_MS + 1000).unref();
            }, options.timeoutMs);
        }
    });
}
/** Run a command string through the platform shell. */
export function runShell(command, options = {}) {
    return run(command, [], { ...options, shell: true });
}
export function isProcessAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        return err.code === 'EPERM';
    }
}
export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
