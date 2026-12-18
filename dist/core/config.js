import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '../util/fs.js';
export const STATE_DIR = '.codebymorning';
export const CONFIG_FILE = 'config.json';
export const DEFAULT_CONFIG = {
    limits: {
        maxDurationMinutes: 480,
        maxAttemptsPerRequirement: 3,
        maxChangedFiles: 60,
        maxChangedLines: 4000,
        attemptTimeoutSec: 1800,
        checkTimeoutSec: 900,
        reserveMinutes: 10,
        maxUsageWaitMinutes: 330,
    },
    allowedPaths: [],
    protectedPaths: [
        // Credentials.
        '.env',
        '.env.*',
        '*.pem',
        '*.key',
        '*.pfx',
        'id_rsa',
        'id_ed25519',
        'secrets/**',
        // Git's own files. In a worktree `.git` is a file, so it is named exactly as well as by directory.
        '.git',
        '.git/**',
        '.gitattributes',
        '.husky/**',
        // CI, this tool's state, and files that configure or instruct an AI assistant.
        '.github/workflows/**',
        '.codebymorning/**',
        '**/.claude/**',
        '.mcp.json',
        'CLAUDE.md',
        'AGENTS.md',
        // Installed dependencies: git ignores them, so a change there would never show up in a diff.
        '**/node_modules/**',
        '**/.venv/**',
        '**/site-packages/**',
    ],
    allowedCommands: [],
    allowNewDependencies: false,
    checks: [],
    setup: [],
    keepEnv: [],
    worktreeDir: '.codebymorning/worktrees',
    review: { enabled: true },
    provider: { name: 'claude-code', allowApiBilling: false, extraAllowedTools: [] },
    report: {},
};
export class ConfigError extends Error {
}
function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function stringArray(value, path) {
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
        throw new ConfigError(`${path} must be an array of strings.`);
    }
    return value;
}
function positiveNumber(value, path) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new ConfigError(`${path} must be a positive number.`);
    }
    return value;
}
function bool(value, path) {
    if (typeof value !== 'boolean')
        throw new ConfigError(`${path} must be true or false.`);
    return value;
}
function parseChecks(value) {
    if (!Array.isArray(value))
        throw new ConfigError('checks must be an array.');
    return value.map((raw, i) => {
        if (!isObject(raw) || typeof raw.command !== 'string' || raw.command.trim() === '') {
            throw new ConfigError(`checks[${i}] needs a "command" string.`);
        }
        const kind = raw.kind ?? 'custom';
        if (!['build', 'test', 'lint', 'typecheck', 'custom'].includes(kind)) {
            throw new ConfigError(`checks[${i}].kind must be build, test, lint, typecheck or custom.`);
        }
        const name = typeof raw.name === 'string' ? raw.name : raw.command;
        return {
            id: typeof raw.id === 'string' ? raw.id : `check-${i + 1}`,
            name,
            kind: kind,
            command: raw.command,
            ...(raw.timeoutSec !== undefined ? { timeoutSec: positiveNumber(raw.timeoutSec, `checks[${i}].timeoutSec`) } : {}),
        };
    });
}
/** Validate a user config object and merge it over the defaults. Unknown keys are rejected so typos surface. */
export function mergeConfig(raw, base = DEFAULT_CONFIG) {
    if (raw === undefined)
        return structuredClone(base);
    if (!isObject(raw))
        throw new ConfigError('The configuration must be a JSON object.');
    const config = structuredClone(base);
    for (const [key, value] of Object.entries(raw)) {
        switch (key) {
            case '$schema':
                break;
            case 'limits': {
                if (!isObject(value))
                    throw new ConfigError('limits must be an object.');
                for (const [k, v] of Object.entries(value)) {
                    if (!(k in config.limits))
                        throw new ConfigError(`Unknown limit "${k}".`);
                    config.limits[k] = positiveNumber(v, `limits.${k}`);
                }
                break;
            }
            case 'allowedPaths':
            case 'allowedCommands':
            case 'setup':
            case 'keepEnv':
                config[key] = stringArray(value, key);
                break;
            case 'protectedPaths':
                // User patterns add to the built-in protections rather than replacing them.
                config.protectedPaths = [...new Set([...base.protectedPaths, ...stringArray(value, key)])];
                break;
            case 'allowNewDependencies':
                config.allowNewDependencies = bool(value, key);
                break;
            case 'checks':
                config.checks = parseChecks(value);
                break;
            case 'worktreeDir':
                if (typeof value !== 'string' || value.trim() === '')
                    throw new ConfigError('worktreeDir must be a path.');
                config.worktreeDir = value;
                break;
            case 'review':
                if (!isObject(value))
                    throw new ConfigError('review must be an object.');
                if (value.enabled !== undefined)
                    config.review.enabled = bool(value.enabled, 'review.enabled');
                break;
            case 'provider': {
                if (!isObject(value))
                    throw new ConfigError('provider must be an object.');
                for (const [k, v] of Object.entries(value)) {
                    if (k === 'name' || k === 'model') {
                        if (typeof v !== 'string')
                            throw new ConfigError(`provider.${k} must be a string.`);
                        config.provider[k] = v;
                    }
                    else if (k === 'allowApiBilling') {
                        config.provider.allowApiBilling = bool(v, 'provider.allowApiBilling');
                    }
                    else if (k === 'extraAllowedTools') {
                        config.provider.extraAllowedTools = stringArray(v, 'provider.extraAllowedTools');
                    }
                    else {
                        throw new ConfigError(`Unknown provider option "${k}".`);
                    }
                }
                break;
            }
            case 'report':
                if (!isObject(value))
                    throw new ConfigError('report must be an object.');
                if (value.greetingName !== undefined) {
                    if (typeof value.greetingName !== 'string')
                        throw new ConfigError('report.greetingName must be a string.');
                    config.report.greetingName = value.greetingName;
                }
                break;
            default:
                throw new ConfigError(`Unknown configuration key "${key}".`);
        }
    }
    return config;
}
export function configPath(repoRoot) {
    return join(repoRoot, STATE_DIR, CONFIG_FILE);
}
export function loadConfig(repoRoot) {
    const file = configPath(repoRoot);
    if (!existsSync(file))
        return structuredClone(DEFAULT_CONFIG);
    let raw;
    try {
        raw = JSON.parse(readFileSync(file, 'utf8'));
    }
    catch (err) {
        throw new ConfigError(`${file} is not valid JSON: ${err.message}`);
    }
    return mergeConfig(raw);
}
export function readRawConfig(repoRoot) {
    const file = configPath(repoRoot);
    if (!existsSync(file))
        return {};
    return JSON.parse(readFileSync(file, 'utf8'));
}
/** Set a dotted key (for example `limits.maxAttemptsPerRequirement`) after validating the result. */
export function setConfigValue(repoRoot, key, rawValue) {
    const raw = readRawConfig(repoRoot);
    let value;
    try {
        value = JSON.parse(rawValue);
    }
    catch {
        value = rawValue.includes(',') ? rawValue.split(',').map((s) => s.trim()) : rawValue;
    }
    const parts = key.split('.');
    let cursor = raw;
    for (const part of parts.slice(0, -1)) {
        if (!isObject(cursor[part]))
            cursor[part] = {};
        cursor = cursor[part];
    }
    const last = parts[parts.length - 1];
    const arrayKeys = ['allowedPaths', 'protectedPaths', 'allowedCommands', 'extraAllowedTools', 'setup', 'keepEnv'];
    cursor[last] = arrayKeys.includes(last) && typeof value === 'string' ? [value] : value;
    const merged = mergeConfig(raw);
    atomicWrite(configPath(repoRoot), `${JSON.stringify(raw, null, 2)}\n`);
    return merged;
}
