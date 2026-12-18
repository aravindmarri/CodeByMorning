import { toPosix } from '../util/fs.js';
import { matchesAny } from '../util/glob.js';
import { findSecrets } from '../util/redact.js';
/**
 * Split a unified diff (`git diff -U0 --no-renames`) into added and removed lines per file.
 *
 * File headers are only read between a `diff --git` line and the first hunk. Inside a hunk a
 * removed line of source that begins with "-- " looks exactly like a "--- " header, and an added
 * line that begins with "++ " looks like a "+++ " header; those are content.
 */
export function parseDiff(diff) {
    const files = [];
    let current;
    let oldPath = '';
    let inHeader = true;
    for (const line of diff.split(/\r?\n/)) {
        if (line.startsWith('diff --git ')) {
            current = undefined;
            oldPath = '';
            inHeader = true;
        }
        else if (line.startsWith('@@')) {
            inHeader = false;
        }
        else if (inHeader && line.startsWith('--- ')) {
            oldPath = line
                .slice(4)
                .replace(/^a\//, '')
                .replace(/^"a\/(.*)"$/, '$1');
        }
        else if (inHeader && line.startsWith('+++ ')) {
            const newPath = line
                .slice(4)
                .replace(/^b\//, '')
                .replace(/^"b\/(.*)"$/, '$1');
            const path = newPath === '/dev/null' ? oldPath : newPath;
            current = { path: toPosix(path.trim()), added: [], removed: [] };
            files.push(current);
        }
        else if (current && !inHeader && line.startsWith('+')) {
            current.added.push(line.slice(1));
        }
        else if (current && !inHeader && line.startsWith('-')) {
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
    /(^|\/)conftest\.py$/i,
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
    { re: /\b(?:it|test|describe|suite)\.(?:skipIf|runIf|todoIf|if)\s*\(/, label: 'a conditionally skipped test' },
    { re: /\b(?:it|test)\.(?:failing|fails)\b/, label: 'a test marked as expected to fail' },
    { re: /[{,]\s*skip\s*:\s*(?:true|['"`])/, label: 'a skipped test' },
    { re: /\b(?:it|test|describe|suite)\s*\(.*[{,]\s*todo\s*:\s*(?:true|['"`])/, label: 'a test marked as todo' },
    { re: /\b(?:t|ctx|this)\.(?:skip|todo)\s*\(/, label: 'a test that skips itself' },
    { re: /@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.(?:skip|expectedFailure)|pytest\.skip\(|self\.skipTest\(/, label: 'a skipped test' },
    { re: /\[(?:Fact|Theory)\s*\(\s*Skip\s*=|\[Ignore\b|\[Explicit\b|Assert\.(?:Ignore|Inconclusive)\(|Skip\.If\(/, label: 'a skipped test' },
    { re: /@(?:Disabled|Ignore)\b/, label: 'a disabled test' },
    { re: /\bt\.Skip(?:f|Now)?\(/, label: 'a skipped test' },
    { re: /#\[ignore\b/, label: 'an ignored test' },
    { re: /\bXCTSkip\b|func\s+disabled_?test/i, label: 'a skipped test' },
];
const ASSERTION = /\bexpect\s*\(|\bassert\w*\b|\.should\b|\bAssert\.\w+|\bVerify\(|\brequire\.\w+\(\s*t\b|\bt\.(?:Error|Fatal)f?\(|\bXCTAssert\w*\(|\.Should\(\)/;
/** A line that declares one test case. A table-driven declaration (`it.each`, a skipIf wrapper) is one line too. */
const TEST_CASE = /\b(?:it|test)(?:\.\w+)*\s*\(\s*['"`]|\b(?:it|test)\.(?:each|for)\b|\b(?:it|test)\.\w+\([^()]*\)\s*\(\s*['"`]|\bdef\s+test_\w+|\[(?:Fact|Theory|Test|TestMethod|TestCase)\b|\bfunc\s+Test\w+\s*\(|#\[test\]|@Test\b|\bfunc\s+test\w+\s*\(/;
const JS_TABLE = /\b(?:it|test)\.(?:each|for)\s*\(/;
const PY_TABLE = /@pytest\.mark\.parametrize\s*\(/;
const SUPPRESSIONS = [
    { re: /eslint-disable|biome-ignore|tslint:disable/, label: 'a lint suppression' },
    { re: /@ts-(?:ignore|nocheck|expect-error)/, label: 'a TypeScript suppression' },
    { re: /#\s*noqa\b|#\s*type:\s*ignore|#\s*pylint:\s*disable/, label: 'a Python check suppression' },
    { re: /#pragma\s+warning\s+disable|\[SuppressMessage\b|<NoWarn>/, label: 'a compiler warning suppression' },
    { re: /\/\/\s*nolint\b/, label: 'a Go lint suppression' },
    { re: /#!?\[allow\(/, label: 'a Rust lint allowance' },
    { re: /@SuppressWarnings\b/, label: 'a Java warning suppression' },
];
const TEST_AWARE = /\bJEST_WORKER_ID\b|\bprocess\.env\.VITEST\b|\bPYTEST_CURRENT_TEST\b|\bimport\.meta\.vitest\b|["']pytest["']\s+in\s+sys\.modules|Environment\.GetEnvironmentVariable\(\s*"(?:DOTNET_)?TEST/;
/** Code that compares NODE_ENV with the literal "test". The literal must be the whole string: "latest" is not a test run. */
function sniffsNodeEnv(line) {
    return /\bprocess\.env(?:\.NODE_ENV\b|\[\s*['"`]NODE_ENV['"`]\s*\])/.test(line) && /['"`]test(?:ing)?['"`]/.test(line);
}
/** Prose is not executed, so it cannot behave differently under test. */
const PROSE = /\.(?:md|mdx|markdown|rst|adoc|txt)$/i;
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
const THRESHOLD = /\b(branches|functions|lines|statements|threshold|fail_under|fail-under|minimum[-_]?coverage|coverageThreshold|min_coverage)\b["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/i;
const SCRIPT_LINE = /^\s*"(test|lint|typecheck|build)"\s*:\s*"((?:[^"\\]|\\.)*)"/;
function isComment(line) {
    return /^\s*(?:\/\/|#(?!\[|pragma|!)|\*|\/\*|<!--)/.test(line);
}
const SLASH_COMMENTS = /\.(?:[cm]?[jt]sx?|go|rs|cs|java|kt|kts|swift|scala|php|dart|c|cc|cpp|h|hpp)$/i;
const HASH_COMMENTS = /\.(?:py|rb|sh)$/i;
/**
 * A line reduced to its code: string contents are emptied and a trailing comment is dropped, so
 * a marker that is only mentioned ("should flag it.skip( calls") is not mistaken for one in use.
 */
function codeOnly(line, path) {
    let code = line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, (text) => `${text[0]}${text[0]}`);
    if (SLASH_COMMENTS.test(path))
        code = code.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '');
    else if (HASH_COMMENTS.test(path))
        code = code.replace(/(^|\s)#(?!\[|!).*$/, '$1');
    return code;
}
/** The lines that are code. A commented-out test or assertion is not a test or an assertion. */
function codeLines(lines, path) {
    return lines.filter((raw) => !isComment(raw)).map((raw) => ({ raw, code: codeOnly(raw, path) }));
}
function count(lines, re) {
    return lines.filter((l) => re.test(l.code)).length;
}
/** Entries in the array literal that `text` starts with ("[[1, 2], [3, 4]]" has two). 0 when it is not a readable literal. */
function arrayEntries(text) {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('['))
        return 0;
    let depth = 0;
    let entries = 0;
    let pending = false;
    let quote = '';
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (quote) {
            if (ch === '\\')
                i++;
            else if (ch === quote)
                quote = '';
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            quote = ch;
            if (depth === 1)
                pending = true;
        }
        else if (ch === '[' || ch === '(' || ch === '{') {
            if (depth === 1)
                pending = true;
            depth++;
        }
        else if (ch === ']' || ch === ')' || ch === '}') {
            depth--;
            if (depth === 0)
                return pending ? entries + 1 : entries;
        }
        else if (ch === ',' && depth === 1) {
            if (pending)
                entries++;
            pending = false;
        }
        else if (depth === 1 && !/\s/.test(ch)) {
            pending = true;
        }
    }
    return 0;
}
/** The text after the first argument of a call whose opening parenthesis has just been consumed. */
function afterFirstArgument(text) {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '[' || ch === '(' || ch === '{')
            depth++;
        else if (ch === ']' || ch === ')' || ch === '}')
            depth--;
        else if (ch === ',' && depth === 0)
            return text.slice(i + 1);
        if (depth < 0)
            return '';
    }
    return '';
}
/**
 * How many test cases the lines declare. A table-driven test counts once per row when the rows
 * are written out where they can be counted, so folding three tests into one table of three rows
 * is not a loss, and folding five into a table of one row is.
 */
function testCases(lines) {
    let total = count(lines, TEST_CASE);
    lines.forEach((line, index) => {
        const rest = () => lines
            .slice(index)
            .map((l) => l.code)
            .join('\n');
        const js = JS_TABLE.exec(line.code);
        if (js)
            total += Math.max(0, arrayEntries(rest().slice(js.index + js[0].length)) - 1);
        const py = PY_TABLE.exec(line.code);
        if (py)
            total += Math.max(0, arrayEntries(afterFirstArgument(rest().slice(py.index + py[0].length))) - 1);
    });
    const theories = count(lines, /\[Theory\b/);
    if (theories > 0)
        total += Math.max(0, count(lines, /\[InlineData\s*\(/) - theories);
    return total;
}
function tally(lines, re, into = new Map()) {
    for (const line of lines) {
        if (!re.test(line.code))
            continue;
        const key = line.raw.trim();
        into.set(key, (into.get(key) ?? 0) + 1);
    }
    return into;
}
/**
 * How many of the removed lines reappear, unchanged, as additions in another test file of the
 * same change: a test that moved rather than one that was dropped. Each addition is used once.
 */
function movedElsewhere(removed, ownAdded, re, pool) {
    const own = tally(ownAdded, re);
    let moved = 0;
    for (const line of removed) {
        if (!re.test(line.code))
            continue;
        const key = line.raw.trim();
        const elsewhere = (pool.get(key) ?? 0) - (own.get(key) ?? 0);
        if (elsewhere > 0) {
            moved++;
            pool.set(key, (pool.get(key) ?? 0) - 1);
        }
    }
    return moved;
}
function thresholdsByName(lines) {
    const found = new Map();
    for (const line of lines) {
        const match = THRESHOLD.exec(line);
        if (!match)
            continue;
        const name = match[1].toLowerCase();
        found.set(name, [...(found.get(name) ?? []), Number(match[2])].sort((a, b) => a - b));
    }
    return found;
}
/** True when any named threshold went down or disappeared, whatever happened to the others. */
function anyThresholdLowered(removed, added) {
    const after = thresholdsByName(added);
    for (const [name, before] of thresholdsByName(removed)) {
        const now = after.get(name) ?? [];
        if (now.length < before.length)
            return true;
        if (before.some((value, i) => now[i] < value))
            return true;
    }
    return false;
}
function scriptLines(lines) {
    const scripts = new Map();
    for (const line of lines) {
        const match = SCRIPT_LINE.exec(line);
        if (match)
            scripts.set(match[1], match[2]);
    }
    return scripts;
}
/** The rule reported when the diff could not be read completely, so a clean scan proves nothing. */
export const DIFF_INCOMPLETE = 'diff-incomplete';
/** Look for changes that make checks pass without making the code right. */
export function scanIntegrity(input) {
    const findings = [];
    if (input.incompleteAt !== undefined) {
        findings.push({
            source: 'integrity',
            rule: DIFF_INCOMPLETE,
            severity: 'high',
            message: `The diff is longer than the ${input.incompleteAt.toLocaleString('en-US')} characters that can be scanned, so part of it was not checked. Weakened tests, suppressions or secrets in that part cannot be ruled out.`,
        });
    }
    const diffs = new Map(parseDiff(input.diff).map((d) => [d.path, d]));
    // Test declarations and assertions added anywhere among the test files, so a test that moved
    // from one file to another is told apart from one that was dropped.
    const addedCases = new Map();
    const addedAssertions = new Map();
    for (const file of input.files) {
        if (file.status === 'D' || !isTestFile(file.path))
            continue;
        const added = codeLines(diffs.get(file.path)?.added ?? [], file.path);
        tally(added, TEST_CASE, addedCases);
        tally(added, ASSERTION, addedAssertions);
    }
    for (const file of input.files) {
        const path = file.path;
        const diff = diffs.get(path) ?? { path, added: [], removed: [] };
        const test = isTestFile(path);
        if (file.status === 'D' && test) {
            findings.push({ source: 'integrity', rule: 'test-deleted', severity: 'high', file: path, message: `Test file ${path} was deleted.` });
            continue;
        }
        if (file.status === 'R' && file.oldPath && isTestFile(file.oldPath) && !test) {
            findings.push({
                source: 'integrity',
                rule: 'test-deleted',
                severity: 'high',
                file: file.oldPath,
                message: `Test file ${file.oldPath} was renamed to ${path}, where it no longer runs as a test.`,
            });
        }
        if (test) {
            const added = codeLines(diff.added, path);
            const removed = codeLines(diff.removed, path);
            for (const marker of SKIP_MARKERS) {
                const hit = added.find((l) => marker.re.test(l.code));
                if (hit && count(added, marker.re) > count(removed, marker.re)) {
                    findings.push({
                        source: 'integrity',
                        rule: 'test-skipped',
                        severity: 'high',
                        file: path,
                        message: `${path} gained ${marker.label}.`,
                        detail: hit.raw.trim().slice(0, 200),
                    });
                    break;
                }
            }
            if (file.status !== 'A') {
                const casesRemoved = testCases(removed) - movedElsewhere(removed, added, TEST_CASE, addedCases) - testCases(added);
                if (casesRemoved > 0) {
                    findings.push({
                        source: 'integrity',
                        rule: 'tests-removed',
                        severity: 'high',
                        file: path,
                        message: `${path} has ${casesRemoved} fewer test case${casesRemoved === 1 ? '' : 's'} than before.`,
                    });
                }
                const assertionsRemoved = count(removed, ASSERTION) - movedElsewhere(removed, added, ASSERTION, addedAssertions) - count(added, ASSERTION);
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
        else if (file.status !== 'D' && !PROSE.test(path)) {
            const sniff = diff.added.find((l) => (TEST_AWARE.test(l) || sniffsNodeEnv(l)) && !isComment(l));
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
                const hits = (lines) => lines.filter((l) => suppression.re.test(l)).length;
                const added = hits(diff.added) - hits(diff.removed);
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
            const thresholdLowered = anyThresholdLowered(diff.removed, diff.added);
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
        // A package.json whose full contents were not supplied (any below the root) is judged from its diff.
        const comparedInFull = path === 'package.json' && Boolean(input.packageJson?.before && input.packageJson.after);
        if (file.status !== 'D' && /(^|\/)package\.json$/.test(path) && !comparedInFull) {
            const after = scriptLines(diff.added);
            for (const [name, before] of scriptLines(diff.removed)) {
                if (after.get(name) === before)
                    continue;
                findings.push({
                    source: 'integrity',
                    rule: 'check-command-changed',
                    severity: 'high',
                    file: path,
                    message: `The "${name}" script in ${path} was ${after.has(name) ? 'changed' : 'removed'}.`,
                    detail: `before: ${before} | after: ${after.get(name) ?? '(removed)'}`,
                });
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
