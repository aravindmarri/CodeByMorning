import { join } from 'node:path';
import { atomicWrite, ensureDir } from '../util/fs.js';
export const SHARE_SCHEMA = 'codebymorning.share/1';
/** Every key path the share file may contain. `[]` stands for any array element. */
export const SHARE_FIELDS = [
    'schema',
    'tool',
    'tool.version',
    'runtime',
    'runtime.os',
    'runtime.node',
    'provider',
    'provider.kind',
    'provider.simulated',
    'session',
    'session.mode',
    'session.status',
    'session.pauseReason',
    'session.verdict',
    'session.verdictTone',
    'session.productiveMs',
    'session.elapsedMs',
    'session.resumeCount',
    'session.attemptsTotal',
    'session.rejectedClaims',
    'session.criticalIssues',
    'session.reviewRan',
    'session.checkoutUntouched',
    'ledger',
    'ledger.total',
    'ledger.verified',
    'ledger.partiallyVerified',
    'ledger.implemented',
    'ledger.blocked',
    'ledger.failed',
    'ledger.deferred',
    'ledger.pending',
    'requirements',
    'requirements[]',
    'requirements[].id',
    'requirements[].status',
    'requirements[].priority',
    'requirements[].dependsOn',
    'requirements[].dependsOn[]',
    'requirements[].attempts',
    'requirements[].claim',
    'requirements[].verification',
    'requirements[].verification.commands',
    'requirements[].verification.manual',
    'requirements[].evidence',
    'requirements[].evidence.passed',
    'requirements[].evidence.failed',
    'requirements[].commits',
    'requirements[].changedFiles',
    'checks',
    'checks[]',
    'checks[].id',
    'checks[].before',
    'checks[].after',
    'checks[].beforePassed',
    'checks[].afterPassed',
    'checks[].tone',
    'tests',
    'tests.measured',
    'tests.passedBefore',
    'tests.failedBefore',
    'tests.passedAfter',
    'tests.failedAfter',
    'tests.skippedAfter',
    'tests.netNewTests',
    'tests.preExistingFailures',
    'tests.newFailures',
    'changes',
    'changes.files',
    'changes.files[]',
    'changes.files[].path',
    'changes.files[].status',
    'changes.files[].added',
    'changes.files[].deleted',
    'changes.files[].binary',
    'changes.linesAdded',
    'changes.linesDeleted',
    'changes.commits',
    'findings',
    'findings[]',
    'findings[].rule',
    'findings[].severity',
    'findings[].source',
    'findings[].resolution',
    'findings[].requirement',
    'reviews',
    'reviews[]',
    'reviews[].round',
    'reviews[].simulated',
    'reviews[].approve',
    'reviews[].reject',
    'reviews[].uncertain',
    'usage',
    'usage.providerCalls',
    'usage.usageLimitHits',
    'usage.reportedCostUsd',
];
const MODES = ['overnight', 'focus', 'plan', 'demo'];
const STATUSES = ['planned', 'running', 'paused', 'stopped', 'completed', 'failed'];
const PAUSE_REASONS = ['usage_limit', 'deadline', 'user_stop', 'provider_unavailable', 'crash', 'error'];
const VERDICTS = ['PLAN READY', 'IN PROGRESS', 'STOPPED', 'PAUSED', 'NOT COMPLETED', 'READY FOR REVIEW', 'NEEDS ATTENTION'];
const TONES = ['ok', 'warn', 'bad', 'info'];
const REQ_STATUSES = ['pending', 'in_progress', 'implemented', 'verified', 'partially_verified', 'blocked', 'failed', 'deferred'];
const PRIORITIES = ['must', 'should', 'could'];
const CLAIMS = ['complete', 'partial', 'blocked'];
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
const SOURCES = ['integrity', 'scope', 'security', 'review', 'regression', 'engine'];
const RESOLUTIONS = ['open', 'reverted', 'corrected', 'accepted'];
const FILE_STATUSES = ['A', 'M', 'D', 'R', 'T'];
function oneOf(value, allowed) {
    return typeof value === 'string' && allowed.includes(value) ? value : 'other';
}
function count(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
/** Only the shapes describe() in model.ts produces; anything else could be free text. */
const CHECK_RESULT = /^(not run|could not run|timed out|passed|failed \(exit -?\d+\)|failed \(exit null\)|\d+ passed, \d+ failed(, \d+ skipped)?)$/;
/** Engine rule ids are short kebab-case words. */
const RULE_ID = /^[a-z][a-z0-9-]{1,47}$/;
const EXTENSION = /\.[a-z0-9]{1,8}$/i;
function osFamily(platform) {
    return platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : platform === 'linux' ? 'linux' : 'other';
}
/** Copy the known-safe fields of a report into a file that can be attached to a public issue. */
export function buildShareReport(model, runtime = { platform: process.platform, nodeVersion: process.versions.node }) {
    const reqIds = new Map();
    model.requirements.forEach((r, i) => reqIds.set(r.id, `R${i + 1}`));
    const reqRef = (id) => (id === undefined ? undefined : reqIds.get(id));
    const elapsed = model.startedAt && model.finishedAt ? Date.parse(model.finishedAt) - Date.parse(model.startedAt) : Number.NaN;
    const pauseReason = model.pauseReason === undefined ? undefined : oneOf(model.pauseReason, PAUSE_REASONS);
    const checkout = model.originalCheckout?.untouched;
    return {
        schema: SHARE_SCHEMA,
        tool: { version: /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(model.toolVersion) ? model.toolVersion : 'unknown' },
        runtime: { os: osFamily(runtime.platform), node: /^\d+\.\d+\.\d+$/.test(runtime.nodeVersion) ? runtime.nodeVersion : 'unknown' },
        provider: { kind: oneOf(model.provider.name, ['claude-code', 'scripted']), simulated: model.provider.simulated === true },
        session: {
            mode: oneOf(model.mode, MODES),
            status: oneOf(model.status, STATUSES),
            ...(pauseReason ? { pauseReason } : {}),
            verdict: oneOf(model.verdict.label, VERDICTS),
            verdictTone: oneOf(model.verdict.tone, TONES) === 'other' ? 'info' : model.verdict.tone,
            productiveMs: count(model.productiveMs),
            ...(Number.isFinite(elapsed) && elapsed >= 0 ? { elapsedMs: elapsed } : {}),
            resumeCount: count(model.resumeCount),
            attemptsTotal: count(model.attemptsTotal),
            rejectedClaims: count(model.rejectedClaims),
            criticalIssues: count(model.criticalIssues),
            reviewRan: model.reviewRan === true,
            ...(typeof checkout === 'boolean' ? { checkoutUntouched: checkout } : {}),
        },
        ledger: {
            total: count(model.ledger.total),
            verified: count(model.ledger.verified),
            partiallyVerified: count(model.ledger.partiallyVerified),
            implemented: count(model.ledger.implemented),
            blocked: count(model.ledger.blocked),
            failed: count(model.ledger.failed),
            deferred: count(model.ledger.deferred),
            pending: count(model.ledger.pending),
        },
        requirements: model.requirements.map((r, i) => {
            const claim = r.claim === undefined ? undefined : oneOf(r.claim, CLAIMS);
            return {
                id: `R${i + 1}`,
                status: oneOf(r.status, REQ_STATUSES),
                priority: oneOf(r.priority, PRIORITIES),
                dependsOn: r.dependsOn.map(reqRef).filter((id) => id !== undefined),
                attempts: count(r.attempts),
                ...(claim ? { claim } : {}),
                verification: { commands: r.verification.filter((v) => v.kind === 'command').length, manual: r.verification.filter((v) => v.kind === 'manual').length },
                evidence: { passed: r.evidence.filter((e) => e.passed).length, failed: r.evidence.filter((e) => !e.passed).length },
                commits: r.commits.length,
                changedFiles: r.changedFiles.length,
            };
        }),
        checks: model.checks.map((c, i) => ({
            id: `check-${i + 1}`,
            before: CHECK_RESULT.test(c.before) ? c.before : 'other',
            after: CHECK_RESULT.test(c.after) ? c.after : 'other',
            ...(typeof c.beforePassed === 'boolean' ? { beforePassed: c.beforePassed } : {}),
            ...(typeof c.afterPassed === 'boolean' ? { afterPassed: c.afterPassed } : {}),
            tone: oneOf(c.tone, TONES) === 'other' ? 'info' : c.tone,
        })),
        tests: {
            measured: model.tests.measured === true,
            ...(model.tests.passedBefore !== undefined ? { passedBefore: count(model.tests.passedBefore) } : {}),
            ...(model.tests.failedBefore !== undefined ? { failedBefore: count(model.tests.failedBefore) } : {}),
            ...(model.tests.passedAfter !== undefined ? { passedAfter: count(model.tests.passedAfter) } : {}),
            ...(model.tests.failedAfter !== undefined ? { failedAfter: count(model.tests.failedAfter) } : {}),
            ...(model.tests.skippedAfter !== undefined ? { skippedAfter: count(model.tests.skippedAfter) } : {}),
            ...(model.tests.netNewTests !== undefined ? { netNewTests: count(model.tests.netNewTests) } : {}),
            preExistingFailures: model.tests.preExistingFailures.length,
            newFailures: model.tests.newFailures.length,
        },
        changes: {
            files: model.files.map((f, i) => {
                const ext = EXTENSION.exec(f.path.split('/').pop() ?? '')?.[0]?.toLowerCase() ?? '';
                return {
                    path: `file-${i + 1}${ext}`,
                    status: oneOf(f.status, FILE_STATUSES),
                    added: count(f.added),
                    deleted: count(f.deleted),
                    ...(f.binary === true ? { binary: true } : {}),
                };
            }),
            linesAdded: count(model.linesAdded),
            linesDeleted: count(model.linesDeleted),
            commits: model.commits.length,
        },
        findings: [...model.openFindings, ...model.handledFindings].map((f) => {
            const requirement = reqRef(f.requirementId);
            return {
                rule: RULE_ID.test(f.rule) ? f.rule : 'other',
                severity: oneOf(f.severity, SEVERITIES),
                source: oneOf(f.source, SOURCES),
                resolution: oneOf(f.resolution, RESOLUTIONS),
                ...(requirement ? { requirement } : {}),
            };
        }),
        reviews: model.reviews.map((r) => ({
            round: count(r.round),
            simulated: r.simulated === true,
            approve: r.verdicts.filter((v) => v.verdict === 'approve').length,
            reject: r.verdicts.filter((v) => v.verdict === 'reject').length,
            uncertain: r.verdicts.filter((v) => v.verdict === 'uncertain').length,
        })),
        usage: {
            providerCalls: count(model.usage.providerCalls),
            usageLimitHits: count(model.usage.usageLimitHits),
            reportedCostUsd: count(model.usage.reportedCostUsd),
        },
    };
}
/** Write report.share.json next to the other report files and return its path. */
export function writeShareReport(reportDir, model) {
    ensureDir(reportDir);
    const file = join(reportDir, 'report.share.json');
    atomicWrite(file, `${JSON.stringify(buildShareReport(model), null, 2)}\n`);
    return file;
}
