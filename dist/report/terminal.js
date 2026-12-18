import { pad } from '../util/term.js';
import { formatClock, formatDuration } from '../util/time.js';
import { STATUS_LABEL, greetingFor, statusTone } from './model.js';
function tone(p, t, text) {
    return t === 'ok' ? p.ok(text) : t === 'warn' ? p.warn(text) : t === 'bad' ? p.bad(text) : p.info(text);
}
function mark(p, t) {
    return tone(p, t, t === 'ok' ? p.sym.ok : t === 'bad' ? p.sym.bad : t === 'warn' ? p.sym.warn : p.sym.pending);
}
function greeting(model) {
    const part = greetingFor(model).toUpperCase();
    return model.greetingName ? `${part}, ${model.greetingName.toUpperCase()}` : part;
}
/** The summary a developer reads first. Designed to be understood in well under a minute. */
export function renderTerminal(model, p) {
    ellipsis = p.sym.arrow === '->' ? '...' : '…';
    const out = [];
    const row = (label, value) => out.push(`  ${pad(label, 26)}${value}`);
    out.push('');
    out.push(`  ${p.bold(greeting(model))}`);
    out.push(`  ${p.dim(model.status === 'completed' ? 'Your session has finished.' : model.verdict.sentence)}`);
    if (model.provider.simulated)
        out.push(`  ${p.warn('SIMULATED AGENT')} scripted edits; verification and git are real`);
    out.push('');
    row('Duration', formatDuration(model.productiveMs));
    row('Requirements', model.ledger.total);
    row('Verified', tone(p, model.ledger.verified === model.ledger.total && model.ledger.total > 0 ? 'ok' : 'info', String(model.ledger.verified)));
    if (model.ledger.partiallyVerified)
        row('Partially verified', p.warn(String(model.ledger.partiallyVerified)));
    if (model.ledger.implemented)
        row('Implemented, unverified', p.warn(String(model.ledger.implemented)));
    if (model.ledger.blocked)
        row('Blocked', p.warn(String(model.ledger.blocked)));
    if (model.ledger.failed)
        row('Failed', p.bad(String(model.ledger.failed)));
    if (model.ledger.deferred + model.ledger.pending)
        row('Not started', model.ledger.deferred + model.ledger.pending);
    if (model.tests.measured) {
        row('Tests passed', model.tests.passedAfter ?? 0);
        if (model.tests.netNewTests !== undefined)
            row('New tests', model.tests.netNewTests);
        if (model.tests.preExistingFailures.length)
            row('Pre-existing failures', p.dim(String(model.tests.preExistingFailures.length)));
        row('New failures', model.tests.newFailures.length ? p.bad(String(model.tests.newFailures.length)) : '0');
    }
    row('Files changed', model.files.length);
    if (model.rejectedClaims)
        row('False "done" claims', p.warn(String(model.rejectedClaims)));
    row('Critical issues', model.criticalIssues ? p.bad(String(model.criticalIssues)) : '0');
    out.push('');
    out.push(`  ${tone(p, model.verdict.tone, p.bold(model.verdict.label))}`);
    if (model.status === 'completed')
        out.push(`  ${model.verdict.sentence}`);
    out.push('');
    const section = (title) => out.push(`  ${p.bold(title)}`);
    const done = model.requirements.filter((r) => r.status === 'verified');
    if (done.length > 0) {
        section('Verified');
        for (const r of done)
            out.push(`  ${p.ok(p.sym.ok)} ${r.id} ${r.title}${r.attempts > 1 ? p.dim(`  (${r.attempts} attempts)`) : ''}`);
        out.push('');
    }
    const rest = model.requirements.filter((r) => r.status !== 'verified');
    if (rest.length > 0) {
        section(model.status === 'planned' ? 'Plan' : 'Not verified');
        for (const r of rest) {
            const t = statusTone(r.status);
            const why = r.history[r.history.length - 1]?.reason ?? '';
            out.push(`  ${mark(p, t)} ${r.id} ${r.title} ${p.dim(`[${STATUS_LABEL[r.status].toLowerCase()}]`)}`);
            if (r.status !== 'pending' && r.status !== 'blocked' && why)
                out.push(`      ${p.dim(clip(why, 110))}`);
        }
        out.push('');
    }
    if (model.decisions.length > 0) {
        section('Needs attention');
        for (const d of model.decisions.slice(0, 6))
            out.push(`  ${p.warn(p.sym.warn)} ${clip(d, 120)}`);
        if (model.decisions.length > 6)
            out.push(`  ${p.dim(`... and ${model.decisions.length - 6} more in the report`)}`);
        out.push('');
    }
    const handled = model.handledFindings.filter((f) => f.resolution === 'reverted' || f.resolution === 'corrected');
    if (handled.length > 0) {
        section('Caught and handled during the run');
        for (const f of handled.slice(0, 5))
            out.push(`  ${p.info(p.sym.dot)} ${clip(f.message, 100)} ${p.dim(`(${f.resolution})`)}`);
        out.push('');
    }
    if (model.originalCheckout) {
        out.push(`  ${model.originalCheckout.untouched ? p.ok(p.sym.ok) : p.warn(p.sym.warn)} ${model.originalCheckout.untouched ? 'Your own checkout was not touched.' : clip(model.originalCheckout.detail, 120)}`);
        out.push('');
    }
    if (model.nextActions.length > 0) {
        section('Recommended next action');
        out.push(`  ${model.nextActions[0]}`);
        for (const a of model.nextActions.slice(1, 3))
            out.push(`  ${p.dim(a)}`);
        out.push('');
    }
    if (model.branch)
        out.push(`  ${p.dim(`Branch   ${model.branch}`)}`);
    out.push(`  ${p.dim(`Session  ${model.sessionId}   ${formatClock(model.startedAt)} ${p.sym.arrow} ${formatClock(model.finishedAt ?? model.generatedAt)}`)}`);
    out.push(`  ${p.dim(`Report   ${model.reportDir}`)}`);
    out.push('');
    return out.join('\n');
}
/** Set per render so plain-ASCII terminals never receive a Unicode ellipsis. */
let ellipsis = '…';
function clip(text, max) {
    const single = text.replace(/\s+/g, ' ').trim();
    return single.length > max ? `${single.slice(0, max - ellipsis.length)}${ellipsis}` : single;
}
