import { matchesAny } from '../util/glob.js';
const MANIFESTS = [
    'package.json',
    '*.csproj',
    '*.fsproj',
    'Directory.Packages.props',
    'requirements*.txt',
    'pyproject.toml',
    'go.mod',
    'Cargo.toml',
    'pom.xml',
    'build.gradle',
    'build.gradle.kts',
    'Gemfile',
    'Package.swift',
];
export function isManifest(path) {
    return matchesAny(path, MANIFESTS) !== undefined;
}
const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', 'Cargo.lock', 'go.sum', 'poetry.lock', 'uv.lock', 'packages.lock.json', 'Gemfile.lock'];
const CONFIG_FILES = [
    '.gitignore',
    '.gitattributes',
    '.npmrc',
    '.nvmrc',
    'Dockerfile',
    'docker-compose*.yml',
    'docker-compose*.yaml',
    '*.config.js',
    '*.config.ts',
    '*.config.mjs',
    '*.config.cjs',
    'appsettings*.json',
    'Makefile',
    '.dockerignore',
    'nuget.config',
    'global.json',
    '.vscode/**',
    '.idea/**',
    'launchSettings.json',
];
/** Names of declared dependencies in a manifest. Deliberately simple: it only needs to notice additions. */
export function dependencyNames(path, content) {
    const names = new Set();
    const file = path.split('/').pop() ?? path;
    if (file === 'package.json') {
        try {
            const pkg = JSON.parse(content);
            for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
                for (const name of Object.keys(pkg[key] ?? {}))
                    names.add(name);
            }
        }
        catch {
            // ignore
        }
    }
    else if (/\.(cs|fs)proj$|\.props$/.test(file)) {
        for (const m of content.matchAll(/<Package(?:Reference|Version)\s+Include="([^"]+)"/g))
            names.add(m[1]);
    }
    else if (/^requirements.*\.txt$/.test(file)) {
        for (const line of content.split(/\r?\n/)) {
            const name = /^\s*([A-Za-z0-9_.-]+)/.exec(line)?.[1];
            if (name && !line.trim().startsWith('#') && !line.trim().startsWith('-'))
                names.add(name.toLowerCase());
        }
    }
    else if (file === 'pyproject.toml') {
        for (const m of content.matchAll(/^\s*["']([A-Za-z0-9_.-]+)\s*(?:[<>=!~\[;].*)?["'],?\s*$/gm))
            names.add(m[1].toLowerCase());
        for (const block of content.matchAll(/\[tool\.poetry\.(?:dev-)?dependencies\]([\s\S]*?)(?=\n\[|$)/g)) {
            for (const m of block[1].matchAll(/^\s*([A-Za-z0-9_.-]+)\s*=/gm))
                names.add(m[1].toLowerCase());
        }
    }
    else if (file === 'go.mod') {
        for (const m of content.matchAll(/^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/\S+)\s+v\S+/gm))
            names.add(m[1]);
    }
    else if (file === 'Cargo.toml') {
        for (const block of content.matchAll(/\[(?:dev-|build-)?dependencies\]([\s\S]*?)(?=\n\[|$)/g)) {
            for (const m of block[1].matchAll(/^\s*([A-Za-z0-9_-]+)\s*=/gm))
                names.add(m[1]);
        }
    }
    else if (file === 'pom.xml') {
        for (const m of content.matchAll(/<artifactId>([^<]+)<\/artifactId>/g))
            names.add(m[1]);
    }
    else if (/^build\.gradle/.test(file)) {
        for (const m of content.matchAll(/(?:implementation|api|compileOnly|runtimeOnly|testImplementation)\s*\(?\s*["']([^"']+)["']/g))
            names.add(m[1]);
    }
    else if (file === 'Gemfile') {
        for (const m of content.matchAll(/^\s*gem\s+["']([^"']+)["']/gm))
            names.add(m[1]);
    }
    return names;
}
/** Compare a change with what the user authorised. Pure: the caller performs any reverts. */
export function scanScope(input) {
    const { files, config, requirements } = input;
    const findings = [];
    const planned = requirements.flatMap((r) => r.files).filter((f) => f.trim() !== '');
    for (const file of files) {
        // A rename touches two paths. If either one is off limits the whole rename is undone, which
        // means restoring the old path as well as removing the new one, so both are reported.
        const paths = file.oldPath && file.oldPath !== file.path ? [file.path, file.oldPath] : [file.path];
        const renamed = paths.length === 2 ? ` (renamed from ${file.oldPath} to ${file.path})` : '';
        const what = file.status === 'D' ? 'deleted' : file.status === 'A' ? 'created' : renamed ? 'renamed' : 'modified';
        const protectedBy = paths.map((p) => matchesAny(p, config.protectedPaths)).find(Boolean);
        if (protectedBy) {
            for (const path of paths) {
                findings.push({
                    source: 'scope',
                    rule: 'protected-path',
                    severity: 'high',
                    file: path,
                    message: matchesAny(path, config.protectedPaths)
                        ? `${path} is protected (${protectedBy}) and was ${what}${renamed}.`
                        : `${path} is the other half of a rename involving a protected path (${protectedBy})${renamed}.`,
                    revert: true,
                });
            }
            continue;
        }
        if (config.allowedPaths.length > 0 && paths.some((p) => !matchesAny(p, config.allowedPaths))) {
            for (const path of paths) {
                findings.push({
                    source: 'scope',
                    rule: 'outside-allowed-paths',
                    severity: 'high',
                    file: path,
                    message: matchesAny(path, config.allowedPaths)
                        ? `${path} is the other half of a rename that leaves the directories this session may change${renamed}.`
                        : `${path} is outside the directories this session may change${renamed}.`,
                    revert: true,
                });
            }
            continue;
        }
        if (file.diffSuppressed) {
            findings.push({
                source: 'scope',
                rule: 'diff-suppressed',
                severity: 'medium',
                file: file.path,
                message: `A .gitattributes rule hides the diff of ${file.path}. It was scanned and is shown as text regardless.`,
            });
        }
        if (matchesAny(file.path, LOCKFILES) || isManifest(file.path))
            continue;
        if (matchesAny(file.path, CONFIG_FILES)) {
            findings.push({ source: 'scope', rule: 'config-changed', severity: 'low', file: file.path, message: `Configuration file ${file.path} was changed.` });
        }
        else if (planned.length > 0 && !matchesPlanned(file.path, planned)) {
            findings.push({
                source: 'scope',
                rule: 'unplanned-file',
                severity: 'info',
                file: file.path,
                message: `${file.path} was changed but no requirement listed it.`,
            });
        }
    }
    for (const manifest of input.manifests) {
        if (manifest.after === undefined)
            continue;
        const before = dependencyNames(manifest.path, manifest.before ?? '');
        const after = dependencyNames(manifest.path, manifest.after);
        const added = [...after].filter((name) => !before.has(name));
        if (added.length > 0 && manifest.before !== undefined) {
            findings.push({
                source: 'scope',
                rule: 'dependency-added',
                severity: config.allowNewDependencies ? 'info' : 'medium',
                file: manifest.path,
                message: `New ${added.length === 1 ? 'dependency' : 'dependencies'} in ${manifest.path}: ${added.slice(0, 8).join(', ')}${added.length > 8 ? ', ...' : ''}.`,
            });
        }
    }
    const totalLines = files.reduce((sum, f) => sum + f.added + f.deleted, 0);
    if (files.length > config.limits.maxChangedFiles) {
        findings.push({
            source: 'scope',
            rule: 'too-many-files',
            severity: 'high',
            message: `${files.length} files changed; the limit for this session is ${config.limits.maxChangedFiles}.`,
        });
    }
    if (totalLines > config.limits.maxChangedLines) {
        findings.push({
            source: 'scope',
            rule: 'change-too-large',
            severity: 'high',
            message: `${totalLines} lines changed; the limit for this session is ${config.limits.maxChangedLines}.`,
        });
    }
    return findings;
}
function matchesPlanned(path, planned) {
    return planned.some((entry) => {
        const clean = entry.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
        if (clean === '')
            return false;
        if (path === clean || path.startsWith(`${clean}/`))
            return true;
        return matchesAny(path, [clean]) !== undefined;
    });
}
