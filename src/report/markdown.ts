import { formatClock, formatDuration } from '../util/time.js';
import type { ReportOptions } from './html.js';
import { REJECTION_LABEL, type ReportModel, STATUS_LABEL } from './model.js';

const cell = (text: string | number) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/**
 * Text that came from an agent, a test runner or a file name is data, not markup: characters that
 * would start formatting, a link, an image, HTML or a mention are neutralised before it is placed in a report.
 */
export function inlineMarkdown(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\`*_[\]<>#~]/g, '\\$&')
    .replace(/!(?=\\\[)/g, '\\!')
    .replace(/@/g, '@\u200b');
}

/** The same for text shown inside a code span, where only the closing backtick matters. */
const inlineCode = (text: string): string => text.replace(/[\r\n]+/g, ' ').replace(/`/g, "'");

function escapedForMarkdown(model: ReportModel): ReportModel {
  const finding = <T extends { message: string }>(f: T): T => ({ ...f, message: inlineMarkdown(f.message) });
  return {
    ...model,
    requirements: model.requirements.map((r) => ({
      ...r,
      title: inlineMarkdown(r.title),
      original: inlineMarkdown(r.original),
      acceptance: r.acceptance.map(inlineMarkdown),
      verification: r.verification.map((v) => ({ ...v, description: inlineMarkdown(v.description), ...(v.command !== undefined ? { command: inlineCode(v.command) } : {}) })),
      risk: inlineMarkdown(r.risk),
      ...(r.claimSummary !== undefined ? { claimSummary: inlineMarkdown(r.claimSummary) } : {}),
      ...(r.blocker !== undefined ? { blocker: inlineMarkdown(r.blocker) } : {}),
      history: r.history.map((h) => ({ ...h, reason: inlineMarkdown(h.reason) })),
      evidence: r.evidence.map((e) => ({ ...e, summary: inlineMarkdown(e.summary), ...(e.command !== undefined ? { command: inlineCode(e.command) } : {}) })),
      changedFiles: r.changedFiles.map(inlineCode),
    })),
    reviews: model.reviews.map((review) => ({
      ...review,
      verdicts: review.verdicts.map((v) => ({ ...v, requirementId: inlineMarkdown(v.requirementId), reason: inlineMarkdown(v.reason) })),
      notes: review.notes.map(inlineMarkdown),
    })),
    tests: { ...model.tests, preExistingFailures: model.tests.preExistingFailures.map(inlineMarkdown), newFailures: model.tests.newFailures.map(inlineMarkdown) },
    openFindings: model.openFindings.map(finding),
    handledFindings: model.handledFindings.map(finding),
    decisions: model.decisions.map(inlineMarkdown),
    notes: model.notes.map(inlineMarkdown),
    files: model.files.map((f) => ({ ...f, path: inlineCode(f.path) })),
    commits: model.commits.map((c) => ({ ...c, subject: inlineMarkdown(c.subject) })),
    rejectedAttempts: model.rejectedAttempts.map((a) => ({
      ...a,
      requirementTitle: inlineMarkdown(a.requirementTitle),
      claim: inlineMarkdown(a.claim),
      caughtBy: a.caughtBy.map((c) => ({
        ...c,
        summary: inlineMarkdown(c.summary),
        ...(c.command !== undefined ? { command: inlineCode(c.command) } : {}),
        ...(c.detail !== undefined ? { detail: inlineCode(c.detail) } : {}),
        ...(c.rule !== undefined ? { rule: inlineCode(c.rule) } : {}),
      })),
    })),
  };
}

/** The anchor GitHub gives a "### R1: Title" heading. */
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/\\/g, '')
    .replace(/[^\w\- ]/g, '')
    .replace(/ /g, '-');

function table(headers: string[], rows: Array<Array<string | number>>): string[] {
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)];
}

function summaryRows(model: ReportModel): Array<[string, string | number]> {
  const rows: Array<[string, string | number]> = [
    ['Status', model.verdict.label],
    ['Productive duration', formatDuration(model.productiveMs)],
    ['Requirements', model.ledger.total],
    ['Verified', model.ledger.verified],
    ['Partially verified', model.ledger.partiallyVerified],
    ['Implemented, not verified', model.ledger.implemented],
    ['Blocked', model.ledger.blocked],
    ['Failed', model.ledger.failed],
    ['Not started', model.ledger.deferred + model.ledger.pending],
  ];
  if (model.tests.measured) {
    rows.push(['Tests passed', model.tests.passedAfter ?? 0]);
    if (model.tests.netNewTests !== undefined) rows.push(['New tests (net)', model.tests.netNewTests]);
    rows.push(['Pre-existing failures', model.tests.preExistingFailures.length], ['New failures', model.tests.newFailures.length]);
  }
  rows.push(
    ['Files changed', model.files.length],
    ['Lines', `+${model.linesAdded} / -${model.linesDeleted}`],
    ['False "done" claims caught', model.rejectedClaims],
    ['Critical issues', model.criticalIssues],
  );
  return rows;
}

export function renderMarkdown(report: ReportModel, options: ReportOptions = {}): string {
  const model = escapedForMarkdown(report);
  const out: string[] = [];
  out.push(`# Morning report: ${model.repoName}`, '');
  out.push(`**${model.verdict.label}.** ${model.verdict.sentence}`, '');
  if (model.provider.simulated) out.push('> The agent in this session was **simulated** (scripted edits). Verification, git operations and this report are real.', '');
  const L = model.ledger;
  out.push(
    `**${L.verified}/${L.total} verified** · **${model.rejectedClaims} false "done" claim${model.rejectedClaims === 1 ? '' : 's'} caught** · **${L.blocked} blocked**${L.failed ? ` · **${L.failed} failed**` : ''} · **${model.decisions.length} need${model.decisions.length === 1 ? 's' : ''} your attention**`,
    '',
  );
  if (model.nextActions.length > 0) {
    out.push('## Next actions', '', ...model.nextActions.map((a, i) => `${i + 1}. ${a}`), '');
  }
  out.push('## What was requested', '', ...model.request.split('\n').map((l) => `> ${l}`), '');
  if (model.requirements.length > 0) {
    out.push(
      '## Outcome by requirement',
      '',
      ...table(
        ['Requirement', 'Status', 'Why'],
        model.requirements.map((r) => [`[${r.id}](#${r.id.toLowerCase()}-${slug(r.title)}) ${r.title}`, STATUS_LABEL[r.status], r.history[r.history.length - 1]?.reason ?? '']),
      ),
      '',
    );
  }
  if (model.rejectedAttempts.length > 0) {
    out.push('## Claims rejected', '', 'The agent reported each of these attempts as complete. The engine ran the checks itself, found otherwise, and did not accept the work.', '');
    for (const a of model.rejectedAttempts) {
      out.push(`### Rejected: ${a.requirementId} attempt ${a.attempt}, ${REJECTION_LABEL[a.outcome].toLowerCase()}`, '');
      out.push(`- **Requirement:** ${a.requirementId}: ${a.requirementTitle}`);
      out.push(`- **Agent claimed:** "${a.claim}"`);
      if (a.caughtBy.length === 0) out.push(`- **Caught by:** ${REJECTION_LABEL[a.outcome]}`);
      else {
        out.push('- **Caught by:**');
        for (const c of a.caughtBy) {
          out.push(
            c.kind === 'finding'
              ? `  - INTEGRITY ${c.summary}${c.rule ? ` (\`${c.rule}\`)` : ''}${c.detail ? `: \`${c.detail}\`` : ''}`
              : `  - FAIL ${c.command ? `\`${c.command}\`: ` : ''}${c.summary}${c.logFile ? ` ([log](../${c.logFile}))` : ''}`,
          );
        }
      }
      out.push(`- **Afterwards:** ${STATUS_LABEL[a.finalStatus]}`, '');
    }
  }
  if (model.decisions.length > 0) {
    out.push('## Needs your attention', '', ...model.decisions.map((d) => `- ${d}`), '');
  }

  out.push('## Summary', '', ...table(['Measure', 'Value'], summaryRows(model)), '');
  out.push(
    ...table(
      ['Session', 'Value'],
      [
        ['Session id', model.sessionId],
        ['Started', formatClock(model.startedAt)],
        ['Finished', model.finishedAt ? formatClock(model.finishedAt) : 'not finished'],
        ['Resumed', `${model.resumeCount} time${model.resumeCount === 1 ? '' : 's'}`],
        ['Branch', model.branch ? `\`${model.branch}\`` : 'none'],
        ['Base', `\`${model.baseBranch}\` at \`${model.baseCommit.slice(0, 8)}\``],
        ['Agent', `${model.provider.name}${model.provider.simulated ? ' (simulated)' : ''}`],
      ],
    ),
    '',
  );

  out.push('## Requirements and evidence', '');
  for (const r of model.requirements) {
    out.push(`### ${r.id}: ${r.title}`, '');
    out.push(`- **Status:** ${STATUS_LABEL[r.status]}`);
    const reason = r.history[r.history.length - 1]?.reason;
    if (reason) out.push(`- **Why:** ${reason}`);
    out.push(`- **Priority:** ${r.priority}${r.dependsOn.length > 0 ? `, depends on ${r.dependsOn.join(', ')}` : ''}`);
    out.push(`- **From the request:** "${r.original}"`);
    if (r.acceptance.length > 0) out.push('- **Acceptance criteria:**', ...r.acceptance.map((a) => `  - ${a}`));
    if (r.verification.length > 0) {
      out.push('- **Verification method:**', ...r.verification.map((v) => `  - ${v.kind === 'command' ? `\`${v.command}\`` : `Human check: ${v.description}`}`));
    }
    if (r.attempts > 0) out.push(`- **Attempts:** ${r.attempts}`);
    if (r.claim) out.push(`- **Agent's claim:** ${r.claim}${r.claimSummary ? `. "${r.claimSummary.replace(/\s+/g, ' ').slice(0, 300)}"` : ''}`);
    if (r.changedFiles.length > 0) out.push(`- **Files:** ${r.changedFiles.map((f) => `\`${f}\``).join(', ')}`);
    if (r.commits.length > 0) out.push(`- **Commits:** ${r.commits.map((c) => `\`${c.slice(0, 8)}\``).join(', ')}`);
    if (r.risk) out.push(`- **Remaining risk:** ${r.risk}`);
    const evidence = r.evidence.slice(-8);
    if (evidence.length > 0) {
      out.push('- **Evidence (most recent):**');
      for (const e of evidence) out.push(`  - ${e.passed ? 'PASS' : 'FAIL'} ${e.command ? `\`${e.command}\`: ` : ''}${e.summary}${e.logFile ? ` ([log](../${e.logFile}))` : ''}`);
    }
    out.push('');
  }

  if (model.checks.length > 0) {
    out.push(
      '## Before and after',
      '',
      ...table(
        ['Check', 'Command', 'Before the session', 'After'],
        model.checks.map((c) => [c.name, `\`${c.command}\``, c.before, c.after]),
      ),
      '',
    );
  }
  if (model.tests.preExistingFailures.length > 0) {
    out.push('### Pre-existing failures (not caused by this session)', '', ...model.tests.preExistingFailures.map((n) => `- ${n}`), '');
  }
  if (model.tests.newFailures.length > 0) {
    out.push('### New failures', '', ...model.tests.newFailures.map((n) => `- ${n}`), '');
  }

  if (model.openFindings.length > 0) {
    out.push(
      '## Open findings',
      '',
      ...table(
        ['Severity', 'Kind', 'Finding', 'Requirement'],
        model.openFindings.map((f) => [f.severity, f.rule, f.message, f.requirementId ?? '']),
      ),
      '',
    );
  }
  if (model.handledFindings.length > 0) {
    out.push(
      '## Caught and handled during the run',
      '',
      ...table(
        ['Kind', 'Finding', 'Outcome'],
        model.handledFindings.map((f) => [f.rule, f.message, f.severity === 'info' && f.resolution === 'open' ? 'noted' : f.resolution]),
      ),
      '',
    );
  }

  out.push('## Independent review', '');
  if (!model.reviewRan) {
    out.push('The independent review did not run.', '');
  } else {
    for (const review of model.reviews) {
      out.push(`Round ${review.round}${review.simulated ? ' (simulated reviewer)' : ''}:`, '');
      out.push(...review.verdicts.map((v) => `- **${v.requirementId}: ${v.verdict}.** ${v.reason}`), ...review.notes.map((n) => `- Note: ${n}`), '');
    }
  }

  if (model.files.length > 0) {
    out.push(
      '## Files changed',
      '',
      ...table(
        ['File', 'Change', '+', '-'],
        model.files.map((f) => [`\`${f.path}\``, { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', T: 'type changed' }[f.status], f.added, f.deleted]),
      ),
      '',
    );
  }
  if (model.commits.length > 0) {
    out.push('## Checkpoints', '', ...model.commits.map((c) => `- \`${c.commit.slice(0, 8)}\` ${c.subject}`), '');
  }
  if (model.reproduce.length > 0) {
    out.push('## Reproduce the verification', '', '```sh', ...model.reproduce, '```', '');
  }
  if (model.originalCheckout) out.push('## Your checkout', '', model.originalCheckout.detail, '');
  if (model.notes.length > 0) out.push('## Notes from planning', '', ...model.notes.map((n) => `- ${n}`), '');
  out.push('## Known limitations', '', ...model.limitations.map((l) => `- ${l}`), '');
  out.push(
    '---',
    `Generated by CodeByMorning ${model.toolVersion} on ${formatClock(model.generatedAt)}. Every figure above comes from recorded session state in \`.codebymorning/sessions/${model.sessionId}\`.`,
    '',
  );
  if (options.creator) {
    const links = options.creator.links.filter((l) => /^https:\/\/[\w.-]+(?:\/[\w./%-]*)?$/.test(l.href)).map((l) => `[${inlineMarkdown(l.label)}](${l.href})`);
    out.push(`Built by ${inlineMarkdown(options.creator.name)}${links.length ? ` · ${links.join(' · ')}` : ''}`, '');
  }
  return out.join('\n');
}

/** A pull request description that states plainly what was and was not verified. */
export function renderPullRequest(report: ReportModel): string {
  const model = escapedForMarkdown(report);
  const out: string[] = [];
  const verified = model.requirements.filter((r) => r.status === 'verified');
  const other = model.requirements.filter((r) => r.status !== 'verified' && r.commits.length > 0);
  const untouched = model.requirements.filter((r) => r.commits.length === 0);
  if (model.provider.simulated)
    out.push('> The agent in this session was **simulated** (scripted edits). Verification and git operations are real. This is a demonstration, not a change to merge.', '');
  out.push('## Summary', '', ...model.request.split('\n').map((l) => `> ${l}`), '');
  if (verified.length > 0)
    out.push(
      '## Verified',
      '',
      ...verified.map(
        (r) =>
          `- **${r.title}** (${r.verification
            .filter((v) => v.kind === 'command')
            .map((v) => `\`${v.command}\``)
            .join(', ')})`,
      ),
      '',
    );
  if (other.length > 0)
    out.push('## Included but not fully verified', '', ...other.map((r) => `- **${r.title}**: ${STATUS_LABEL[r.status].toLowerCase()}. ${r.history[r.history.length - 1]?.reason ?? ''}`), '');
  if (untouched.length > 0) out.push('## Not included', '', ...untouched.map((r) => `- **${r.title}**: ${STATUS_LABEL[r.status].toLowerCase()}${r.blocker ? ` (${r.blocker})` : ''}`), '');
  if (model.checks.length > 0)
    out.push(
      '## Test plan',
      '',
      ...table(
        ['Check', 'Before', 'After'],
        model.checks.map((c) => [`\`${c.command}\``, c.before, c.after]),
      ),
      '',
    );
  if (model.tests.preExistingFailures.length > 0) out.push(`Pre-existing failures, unchanged by this PR: ${model.tests.preExistingFailures.join('; ')}.`, '');
  if (model.decisions.length > 0) out.push('## For the reviewer', '', ...model.decisions.map((d) => `- ${d}`), '');
  const risks = model.requirements.filter((r) => r.commits.length > 0 && r.risk);
  if (risks.length > 0) out.push('## Remaining risks', '', ...risks.map((r) => `- **${r.title}**: ${r.risk}`), '');
  const review = !model.reviewRan ? 'did not run' : model.provider.simulated ? 'ran (simulated reviewer)' : 'ran';
  out.push(`Changes: ${model.files.length} file${model.files.length === 1 ? '' : 's'}, +${model.linesAdded} / -${model.linesDeleted}. Independent review: ${review}.`);
  if (model.rejectedClaims > 0)
    out.push(
      `During the session ${model.rejectedClaims} attempt${model.rejectedClaims === 1 ? ' was' : 's were'} reported as complete by the agent and rejected by verification before the work above was accepted.`,
    );
  out.push(
    '',
    '"Verified" means the listed checks passed when CodeByMorning ran them and no weakened test was detected. It does not prove the change is correct or complete; please review the diff.',
    '',
  );
  out.push(`Generated by CodeByMorning ${model.toolVersion} from recorded session evidence.`, '');
  return out.join('\n');
}
