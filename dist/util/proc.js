import { spawn, spawnSync } from 'node:child_process';
const DEFAULT_MAX_OUTPUT = 2_000_000;
export function killTree(child) {
    if (child.pid === undefined || child.exitCode !== null)
        return;
    try {
        if (process.platform === 'win32') {
            spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        }
        else {
            try {
                process.kill(-child.pid, 'SIGTERM');
            }
            catch {
                child.kill('SIGTERM');
            }
        }
    }
    catch {
        // The process may already be gone.
    }
}
function cap(text, max) {
    if (text.length <= max)
        return text;
    const half = Math.floor(max / 2);
    return `${text.slice(0, half)}\n... [${text.length - max} characters omitted] ...\n${text.slice(-half)}`;
}
export function run(command, args, options = {}) {
    const started = Date.now();
    const max = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
    return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let output = '';
        let timedOut = false;
        let settled = false;
        let timer;
        const finish = (exitCode, spawnError) => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            resolve({
                exitCode,
                stdout: cap(stdout, max),
                stderr: cap(stderr, max),
                output: cap(output, max),
                timedOut,
                durationMs: Date.now() - started,
                ...(spawnError ? { spawnError } : {}),
            });
        };
        let child;
        try {
            child = spawn(command, args, {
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
        options.onSpawn?.(child);
        child.stdout?.setEncoding('utf8').on('data', (chunk) => {
            stdout += chunk;
            output += chunk;
        });
        child.stderr?.setEncoding('utf8').on('data', (chunk) => {
            stderr += chunk;
            output += chunk;
        });
        child.on('error', (err) => finish(null, err.message));
        child.on('close', (code) => finish(code));
        child.stdin?.on('error', () => { });
        if (options.input !== undefined)
            child.stdin?.write(options.input);
        child.stdin?.end();
        if (options.timeoutMs && options.timeoutMs > 0) {
            timer = setTimeout(() => {
                timedOut = true;
                killTree(child);
                setTimeout(() => finish(null), 3000).unref();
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
