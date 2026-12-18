const VALUE_FLAGS = new Set(['until', 'for', 'plan', 'session', 'template', 'allow', 'protect', 'max-attempts', 'model', 'format', 'base', 'dir', 'script', 'provider', 'name', 'check']);
const REPEATABLE = new Set(['allow', 'protect', 'check']);
export class UsageError extends Error {
}
export function parseArgs(argv) {
    const positional = [];
    const flags = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--') {
            positional.push(...argv.slice(i + 1));
            break;
        }
        if (arg.startsWith('--')) {
            const [rawName, inline] = arg.slice(2).split(/=(.*)/s, 2);
            const name = rawName;
            if (VALUE_FLAGS.has(name)) {
                const value = inline ?? argv[++i];
                if (value === undefined)
                    throw new UsageError(`--${name} needs a value.`);
                if (REPEATABLE.has(name)) {
                    flags[name] = [...(flags[name] ?? []), value];
                }
                else {
                    flags[name] = value;
                }
            }
            else {
                flags[name] = inline ?? true;
            }
        }
        else if (arg === '-h') {
            flags.help = true;
        }
        else if (arg === '-v') {
            flags.version = true;
        }
        else {
            positional.push(arg);
        }
    }
    const command = positional.shift() ?? '';
    return { command, positional, flags };
}
export function str(flags, name) {
    const value = flags[name];
    return typeof value === 'string' ? value : undefined;
}
export function list(flags, name) {
    const value = flags[name];
    return Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
}
