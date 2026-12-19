import { UserError } from '../util/errors.js';
const VALUE_FLAGS = new Set(['until', 'for', 'plan', 'session', 'template', 'allow', 'protect', 'max-attempts', 'model', 'format', 'base', 'dir', 'script', 'provider', 'name', 'check']);
const REPEATABLE = new Set(['allow', 'protect', 'check']);
export class UsageError extends UserError {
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
/** Flags each command accepts, beyond --help and --version. A command that is not listed is not checked. */
const COMMAND_FLAGS = {
    demo: ['dir', 'fast', 'open'],
    doctor: ['json'],
    plan: ['template', 'plan', 'focus', 'check', 'allow', 'protect', 'max-attempts', 'no-review', 'model', 'for', 'until', 'provider', 'script'],
    start: ['template', 'plan', 'focus', 'check', 'allow', 'protect', 'max-attempts', 'no-review', 'model', 'for', 'until', 'provider', 'script', 'session', 'detach'],
    run: ['script'],
    resume: ['until', 'for', 'detach', 'script'],
    status: ['json'],
    stop: [],
    report: ['format', 'json', 'open', 'share'],
    review: ['diff'],
    fix: ['session', 'for', 'script'],
    pr: ['create'],
    keep: [],
    discard: ['yes'],
    history: ['json'],
    config: [],
    audit: ['base', 'json'],
    templates: [],
    help: [],
    version: [],
    '': [],
};
/** Reject a flag the command does not know, so a typo is never silently ignored. */
export function assertKnownFlags(args) {
    const allowed = COMMAND_FLAGS[args.command];
    if (!allowed)
        return;
    for (const name of Object.keys(args.flags)) {
        if (name === 'help' || name === 'version' || allowed.includes(name))
            continue;
        throw new UsageError(`Unknown option "--${name}".`);
    }
}
export function str(flags, name) {
    const value = flags[name];
    return typeof value === 'string' ? value : undefined;
}
export function list(flags, name) {
    const value = flags[name];
    return Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
}
