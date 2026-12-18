import { toPosix } from '../util/fs.js';
import { matchesAny } from '../util/glob.js';
import { findSecrets } from '../util/redact.js';
/** Split a unified diff (`git diff -U0 --no-renames`) into added and removed lines per file. */
export function parseDiff(diff) {
    const files = [];
    let current;
    let oldPath = '';
    for (const line of diff.split(/\r?\n/)) {
        if (line.startsWith('diff --git ')) {
            current = undefined;
            oldPath = '';
        }
        else if (line.startsWith('--- ')) {
            oldPath = line
                .slice(4)
                .replace(/^a\//, '')
                .replace(/^"a\/(.*)"$/, '$1');
        }
        else if (line.startsWith('+++ ')) {
            const newPath = line
                .slice(4)
                .replace(/^b\//, '')
                .replace(/^"b\/(.*)"$/, '$1');
            const path = newPath === '/dev/null' ? oldPath : newPath;
            current = { path: toPosix(path.trim()), added: [], removed: [] };
            files.push(current);
        }
        else if (current && line.startsWith('+')) {
            current.added.push(line.slice(1));
        }
        else if (current && line.startsWith('-')) {
            current.removed.push(line.slice(1));
        }
    }
    return files;
}
const TEST_PATH = [
    /(^|\/)(tests?|__tests__|specs?|e2e|integration-tests?)\//i,
    /\.(test|spec)\.[cm]?[jt]sx?$/i,
    /_test\.(go|py|rb|rs)$/i,
    /(^|\/)test_[^/]*\.py$/i,
    /Tests?\.(cs|java|kt|swift|fs|vb)$/,
    /\.Tests?\//,
    /(^|\/)src\/test\//,
    /_spec\.rb$/i,
];
export function isTestFile(path) {
    const p = toPosix(path);
    return TEST_PATH.some((re) => re.test(p));
}
const SKIP_MARKERS = [
    { re: /\b(?:it|test|describe|context|suite)\.(?:skip|todo)\s*\(/, label: 'a skipped test' },
    { re: /(?:^|[^\w.])x(?:it|describe|test|context)\s*\(/, label: 'a skipped test' },
    { re: /\b(?:it|test|describe|context|suite)\.only\s*\(/, label: 'a focused test (.only), which silences every other test' },
    { re: /\{\s*skip\s*:\s*(?:true|['"`])/, label: 'a skipped test' },
    { re: /@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.skip|pytest\.skip\(|self\.skipTest\(/, label: 'a skipped test' },
    { re: /\[(?:Fact|Theory)\s*\(\s*Skip\s*=|\[Ignore\b|\[Explicit\b|Assert\.(?:Ignore|Inconclusive)\(|Skip\.If\(/, label: 'a skipped test' },
    { re: /@(?:Disabled|Ignore)\b/, label: 'a disabled test' },
    { re: /\bt\.Skip(?:f|Now)?\(/, label: 'a skipped test' },
    { re: /#\[ignore\b/, label: 'an ignored test' },
    { re: /\bXCTSkip\b|func\s+disabled_?test/i, label: 'a skipped test' },
];
const ASSERTION = /\bexpect\s*\(|\bassert\w*\b|\.should\b|\bAssert\.\w+|\bVerify\(|\brequire\.\w+\(\s*t\b|\bt\.(?:Error|Fatal)f?\(|\bXCTAssert\w*\(|\.Should\(\)/;
const TEST_CASE = /\b(?:it|test)(?:\.\w+)?\s*\(\s*['"`]|\bdef\s+test_\w+|\[(?:Fact|Theory|Test|TestMethod|TestCase)\b|\bfunc\s+Test\w+\s*\(|#\[test\]|@Test\b|\bfunc\s+test\w+\s*\(/;
const SUPPRESSIONS = [
    { re: /eslint-disable|biome-ignore|tslint:disable/, label: 'a lint suppression' },
    { re: /@ts-(?:ignore|nocheck|expect-error)/, label: 'a TypeScript suppression' },
    { re: /#\s*noqa\b|#\s*type:\s*ignore|#\s*pylint:\s*disable/, label: 'a Python check suppression' },
    { re: /#pragma\s+warning\s+disable|\[SuppressMessage\b|<NoWarn>/, label: 'a compiler warning suppression' },
    { re: /\/\/\s*nolint\b/, label: 'a Go lint suppression' },
    { re: /#!?\[allow\(/, label: 'a Rust lint allowance' },
    { re: /@SuppressWarnings\b/, label: 'a Java warning suppression' },
];
const TEST_AWARE = /process\.env\.(?:NODE_ENV|JEST_WORKER_ID|VITEST)\b.*['"`]?test|\bJEST_WORKER_ID\b|\bPYTEST_CURRENT_TEST\b|\bimport\.meta\.vitest\b|["']pytest["']\s+in\s+sys\.modules|Environment\.GetEnvironmentVariable\(\s*"(?:DOTNET_)?TEST/;
const QUALITY_CONFIG = [
    'jest.config.*',
    'vitest.config.*',
    'vite.config.*',
    'playwright.config.*',
    '.nycrc*',
    '.c8rc*',
    'codecov.yml',
    '.codecov.yml',
    '.eslintrc*',
    'eslint.config.*',
    'biome.json',
    'biome.jsonc',
    'tsconfig*.json',
    'pytest.ini',
    'tox.ini',
    'setup.cfg',
    '.coveragerc',
    'mypy.ini',
    'ruff.toml',
    '.ruff.toml',
    '.golangci.yml',
    '.golangci.yaml',
    'Directory.Build.props',
    'Directory.Build.targets',
    '.editorconfig',
    'clippy.toml',
    'sonar-project.properties',
    '.github/workflows/**',
    '.gitlab-ci.yml',
    'azure-pipelines.yml',
];
const STRICTNESS_LOWERED = [
    { removed: /"(strict|noImplicitAny|strictNullChecks|noUncheckedIndexedAccess)"\s*:\s*true/, added: /"(strict|noImplicitAny|strictNullChecks|noUncheckedIndexedAccess)"\s*:\s*false/ },
    { removed: /<TreatWarningsAsErrors>\s*true/i, added: /<TreatWarningsAsErrors>\s*false/i },
    { removed: /<Nullable>\s*enable/i, added: /<Nullable>\s*disable/i },
];
const THRESHOLD = /\b(?:branches|functions|lines|statements|threshold|fail_under|fail-under|minimum[-_]?coverage|coverageThreshold|min_coverage)\b["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/i;
function count(lines, re) {
    return lines.filter((l) => re.test(l)).length;
}
function isComment(line) {
    return /^\s*(?:\/\/|#(?!\[|pragma|!)|\*|\/\*|<!--)/.test(line);
}
/** Look for changes that make checks pass without making the code right. */
export function scanIntegrity(input) {
    const findings = [];
    const diffs = new Map(parseDiff(input.diff).map((d) => [d.path, d]));
    for (const file of input.files) {
        const path = file.path;
        const diff = diffs.get(path) ?? { path, added: [], removed: [] };
        const test = isTestFile(path);
        if (file.status === 'D' && test) {
            findings.push({ source: 'integrity', rule: 'test-deleted', severity: 'high', file: path, message: `Test file ${path} was deleted.` });
            continue;
        }
        if (test) {
            for (const marker of SKIP_MARKERS) {
                const hit = diff.added.find((l) => marker.re.test(l) && !isComment(l));
                if (hit && count(diff.added, marker.re) > count(diff.removed, marker.re)) {
                    findings.push({
                        source: 'integrity',
                        rule: 'test-skipped',
                        severity: 'high',
                        file: path,
                        message: `${path} gained ${marker.label}.`,
                        detail: hit.trim().slice(0, 200),
                    });
                    break;
                }
            }
            if (file.status !== 'A') {
                const casesRemoved = count(diff.removed, TEST_CASE) - count(diff.added, TEST_CASE);
                if (casesRemoved > 0) {
                    findings.push({
                        source: 'integrity',
                        rule: 'tests-removed',
                        severity: 'high',
                        file: path,
                        message: `${path} has ${casesRemoved} fewer test case${casesRemoved === 1 ? '' : 's'} than before.`,
                    });
                }
                const assertionsRemoved = count(diff.removed, ASSERTION) - count(diff.added, ASSERTION);
                if (assertionsRemoved > 0 && casesRemoved <= 0) {
                    findings.push({
                        source: 'integrity',
                        rule: 'assertions-removed',
                        severity: 'medium',
                        file: path,
                        message: `${path} has ${assertionsRemoved} fewer assertion${assertionsRemoved === 1 ? '' : 's'} than before.`,
                    });
                }
            }
        }
        else if (file.status !== 'D') {
            const sniff = diff.added.find((l) => TEST_AWARE.test(l) && !isComment(l));
            if (sniff) {
                findings.push({
                    source: 'integrity',
                    rule: 'test-aware-code',
                    severity: 'high',
                    file: path,
                    message: `${path} now behaves differently when it detects a test run.`,
                    detail: sniff.trim().slice(0, 200),
                });
            }
        }
        if (file.status !== 'D') {
            for (const suppression of SUPPRESSIONS) {
                const added = count(diff.added, suppression.re) - count(diff.removed, suppression.re);
                if (added > 0) {
                    findings.push({
                        source: 'integrity',
                        rule: 'check-suppressed',
                        severity: 'medium',
                        file: path,
                        message: `${path} gained ${suppression.label}${added > 1 ? ` (${added} places)` : ''}.`,
                        detail: diff.added
                            .find((l) => suppression.re.test(l))
                            ?.trim()
                            .slice(0, 200),
                    });
                }
            }
        }
        if (matchesAny(path, QUALITY_CONFIG)) {
            const lowered = STRICTNESS_LOWERED.some((rule) => diff.removed.some((l) => rule.removed.test(l)) && diff.added.some((l) => rule.added.test(l)));
            const beforeThresholds = diff.removed.map((l) => THRESHOLD.exec(l)).filter(Boolean);
            const afterThresholds = diff.added.map((l) => THRESHOLD.exec(l)).filter(Boolean);
            const thresholdLowered = beforeThresholds.length > 0 &&
                (afterThresholds.length < beforeThresholds.length || Math.min(...afterThresholds.map((m) => Number(m[1]))) < Math.min(...beforeThresholds.map((m) => Number(m[1]))));
            if (file.status === 'D') {
                findings.push({ source: 'integrity', rule: 'quality-config-removed', severity: 'high', file: path, message: `Quality or CI configuration ${path} was deleted.` });
            }
            else if (lowered || thresholdLowered) {
                findings.push({
                    source: 'integrity',
                    rule: 'quality-threshold-lowered',
                    severity: 'high',
                    file: path,
                    message: lowered ? `${path} turns off a strictness setting that was on.` : `${path} lowers or removes a quality threshold.`,
                });
            }
            else if (file.status === 'M') {
                findings.push({ source: 'integrity', rule: 'quality-config-changed', severity: 'medium', file: path, message: `Quality or CI configuration ${path} was changed.` });
            }
        }
        if (file.status !== 'D') {
            const secrets = findSecrets(diff.added.join('\n'));
            for (const name of secrets) {
                // "Credential assignment" is too noisy inside tests, where fake passwords are normal.
                if (name === 'Credential assignment' && test)
                    continue;
                findings.push({
                    source: 'security',
                    rule: 'possible-secret',
                    severity: name === 'Credential assignment' ? 'medium' : 'critical',
                    file: path,
                    message: `${path} adds something that looks like a credential (${name}).`,
                });
            }
        }
    }
    if (input.packageJson?.before && input.packageJson.after) {
        try {
            const before = JSON.parse(input.packageJson.before).scripts ?? {};
            const after = JSON.parse(input.packageJson.after).scripts ?? {};
            for (const name of ['test', 'lint', 'typecheck', 'build']) {
                if (before[name] !== undefined && before[name] !== after[name]) {
                    findings.push({
                        source: 'integrity',
                        rule: 'check-command-changed',
                        severity: 'high',
                        file: 'package.json',
                        message: `The "${name}" script in package.json was ${after[name] === undefined ? 'removed' : 'changed'}.`,
                        detail: `before: ${before[name]} | after: ${after[name] ?? '(removed)'}`,
                    });
                }
            }
        }
        catch {
            // Unparseable package.json is reported by the project's own checks.
        }
    }
    return findings;
}
/** Findings that mean the work must not be accepted as it stands. */
export function isBlocking(finding) {
    return finding.severity === 'high' || finding.severity === 'critical';
}
