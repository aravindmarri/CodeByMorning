import { formatClock, formatDuration } from '../util/time.js';
import { type ReportModel, STATUS_LABEL, type Tone, greetingFor, statusTone } from './model.js';

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The CodeByMorning mark: a sun rising between code brackets, carrying a checkmark. */
export const LOGO_SVG = `<svg class="logo" viewBox="0 0 64 64" width="40" height="40" aria-hidden="true"><path d="M17 20 6 33l11 13" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M47 20l11 13-11 13" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M19 44a13 13 0 0 1 26 0z" fill="var(--sun)"/><path d="M26.5 37.5l4 4 7.5-8.5" fill="none" stroke="var(--sun-ink)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 48h34" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>`;

const CSS = `
:root{--bg:#faf7f1;--surface:#fff;--ink:#17202e;--muted:#566173;--line:#e3ddd0;--sun:#e39a2d;--sun-ink:#17202e;--ok:#17703f;--ok-bg:#e3f3e8;--warn:#8a5a00;--warn-bg:#fbeecf;--bad:#b3261e;--bad-bg:#fbe4e1;--info:#33527a;--info-bg:#e4ecf6;--code:#f2ede3;--add:#e3f3e8;--del:#fbe4e1}
@media (prefers-color-scheme:dark){:root{--bg:#0e1420;--surface:#161e2d;--ink:#e8ecf2;--muted:#a3afc0;--line:#2a3447;--sun:#f0b04a;--sun-ink:#0e1420;--ok:#6fd49a;--ok-bg:#143524;--warn:#f0c060;--warn-bg:#3a2d10;--bad:#ff9a90;--bad-bg:#431a17;--info:#9dbbe6;--info-bg:#1b2a40;--code:#101826;--add:#143524;--del:#431a17}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
li,dd,blockquote,td,p,summary{overflow-wrap:anywhere}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
main{max-width:980px;margin:0 auto;padding:24px 20px 64px}
header.top{display:flex;align-items:center;gap:12px;padding:8px 0 20px;border-bottom:1px solid var(--line)}
header.top .name{font-weight:650;letter-spacing:.01em}
header.top .meta{margin-left:auto;color:var(--muted);font-size:.875rem;text-align:right}
header.top .sub{color:var(--muted);font-size:.875rem}
h1{font-size:1.75rem;line-height:1.2;margin:28px 0 6px}
h2{font-size:1.15rem;margin:40px 0 12px;padding-bottom:6px;border-bottom:1px solid var(--line)}
h3{font-size:1rem;margin:0}
p{margin:8px 0}
a{color:var(--info)}
code,pre,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:.875rem}
code{background:var(--code);padding:.1em .35em;border-radius:4px;word-break:break-word}
pre{background:var(--code);padding:12px 14px;border-radius:8px;overflow:auto;margin:8px 0;line-height:1.45}
pre code{background:none;padding:0}
blockquote{margin:8px 0;padding:10px 16px;border-left:4px solid var(--sun);background:var(--surface);border-radius:0 8px 8px 0;white-space:pre-wrap}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:.8125rem;font-weight:600;white-space:nowrap}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}.info{color:var(--info)}
.badge.ok{background:var(--ok-bg)}.badge.warn{background:var(--warn-bg)}.badge.bad{background:var(--bad-bg)}.badge.info{background:var(--info-bg)}
.verdict{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;margin:10px 0 4px}
.verdict .badge{font-size:.95rem;padding:5px 14px;letter-spacing:.04em}
.banner{background:var(--warn-bg);color:var(--ink);border:2px solid var(--warn);border-radius:10px;padding:12px 16px;margin:0 0 16px;overflow-wrap:anywhere}
.banner strong{color:var(--warn);text-transform:uppercase;letter-spacing:.04em;margin-right:6px}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin:20px 0 0;padding:0;list-style:none}
.stats li{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.stats .n{display:block;font-size:1.6rem;font-weight:650;line-height:1.15;font-variant-numeric:tabular-nums}
.stats .l{color:var(--muted);font-size:.8125rem}
.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:14px 18px;margin:12px 0}
.card.next{border-left:4px solid var(--sun)}
ul.plain,ol.plain{margin:6px 0;padding-left:22px}
ul.plain li,ol.plain li{margin:4px 0}
details.req{background:var(--surface);border:1px solid var(--line);border-radius:10px;margin:10px 0}
details.req>summary{cursor:pointer;padding:12px 16px;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;list-style:none}
details.req>summary::-webkit-details-marker{display:none}
details.req>summary::before{content:"+";width:1ch;color:var(--muted);font-family:ui-monospace,Menlo,Consolas,monospace}
details.req[open]>summary::before{content:"-"}
details.req>summary .id{font-weight:650;color:var(--muted)}
details.req>summary .t{font-weight:600;flex:1 1 240px}
details.req .body{padding:2px 18px 16px;border-top:1px solid var(--line)}
details.req .why{color:var(--muted);margin:10px 0}
dl.kv{display:grid;grid-template-columns:minmax(120px,170px) 1fr;gap:6px 14px;margin:12px 0}
dl.kv dt{color:var(--muted);font-size:.875rem}
dl.kv dd{margin:0;min-width:0}
.tablewrap{overflow-x:auto;margin:8px 0}
table{border-collapse:collapse;width:100%;font-size:.9rem}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:.8125rem}
td.num{text-align:right;font-variant-numeric:tabular-nums}
details.sub>summary{cursor:pointer;color:var(--info);margin:8px 0}
pre.diff{max-height:480px}
pre.diff .a{background:var(--add);display:block}
pre.diff .d{background:var(--del);display:block}
pre.diff .h{color:var(--info);display:block}
button{font:inherit;font-size:.8125rem;color:var(--ink);background:var(--surface);border:1px solid var(--muted);border-radius:6px;padding:4px 10px;cursor:pointer}
button:hover{border-color:var(--muted)}
:focus-visible{outline:3px solid var(--ink);outline-offset:2px;border-radius:4px}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
footer{margin-top:48px;padding-top:16px;border-top:1px solid var(--line);color:var(--muted);font-size:.8125rem}
.skip{position:absolute;left:-999px}
.skip:focus{left:12px;top:12px;background:var(--surface);padding:8px 12px;border-radius:6px;z-index:2}
@media (max-width:560px){main{padding:16px 14px 48px}header.top .meta{display:none}dl.kv{grid-template-columns:1fr}h1{font-size:1.4rem}details.req>summary{padding:12px}details.req .body{padding:2px 12px 14px}th,td{padding:6px}table.stack,table.stack tbody{display:block}table.stack thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}table.stack tr{display:block;padding:6px 0;border-bottom:1px solid var(--line)}table.stack td{display:flow-root;padding:3px 0 3px 7.5em;border:0;text-align:left}table.stack td::before{content:attr(data-label);float:left;width:7em;margin-left:-7.5em;color:var(--muted);font-size:.8125rem}table.stack td:empty{display:none}}
@media print{body{background:#fff}details.req{break-inside:avoid}.toolbar,button{display:none}pre,pre.diff{max-height:none;overflow:visible;white-space:pre-wrap}}
@media (prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important;animation:none!important}}
`;

const SCRIPT = `
document.querySelectorAll('[data-copy]').forEach(function(b){b.addEventListener('click',function(){var t=document.getElementById(b.getAttribute('data-copy'));if(!t||!navigator.clipboard)return;navigator.clipboard.writeText(t.textContent||'').then(function(){var o=b.textContent;b.textContent='Copied';setTimeout(function(){b.textContent=o},1500)})})});
window.addEventListener('beforeprint',function(){document.querySelectorAll('details').forEach(function(d){d.open=true})});
document.querySelectorAll('[data-toggle]').forEach(function(b){b.addEventListener('click',function(){var open=b.getAttribute('data-toggle')==='open';document.querySelectorAll('details.req').forEach(function(d){d.open=open})})});
`;

const badge = (tone: Tone, text: string) => `<span class="badge ${tone}">${esc(text)}</span>`;

function stat(n: string | number, label: string, tone?: Tone): string {
  return `<li><span class="n${tone ? ` ${tone}` : ''}">${esc(n)}</span><span class="l">${esc(label)}</span></li>`;
}

function diffHtml(diff: string): string {
  return diff
    .split('\n')
    .map((line) => {
      const cls = line.startsWith('@@') || line.startsWith('diff --git') ? 'h' : line.startsWith('+') && !line.startsWith('+++') ? 'a' : line.startsWith('-') && !line.startsWith('---') ? 'd' : '';
      return cls ? `<span class="${cls}">${esc(line)}</span>` : `${esc(line)}\n`;
    })
    .join('');
}

function list(items: string[], ordered = false): string {
  const tag = ordered ? 'ol' : 'ul';
  return `<${tag} class="plain">${items.map((i) => `<li>${esc(i)}</li>`).join('')}</${tag}>`;
}

/** Tables of three or more columns become one labelled block per row on narrow screens. */
function table(headers: string[], rows: string[][], numeric: number[] = []): string {
  const stack = headers.length > 2;
  return `<div class="tablewrap"><table${stack ? ' class="stack"' : ''}><thead><tr>${headers.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c, i) => `<td${numeric.includes(i) ? ' class="num"' : ''}${stack ? ` data-label="${esc(headers[i])}"` : ''}>${c}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
}

/** A single self-contained HTML file: no network requests, no external fonts, works offline. */
export function renderHtml(model: ReportModel): string {
  const v = model.verdict;
  const stats: string[] = [
    stat(formatDuration(model.productiveMs), 'Productive duration'),
    stat(model.ledger.total, 'Requirements'),
    stat(model.ledger.verified, 'Verified', model.ledger.verified > 0 ? 'ok' : undefined),
  ];
  if (model.ledger.partiallyVerified) stats.push(stat(model.ledger.partiallyVerified, 'Partially verified', 'warn'));
  if (model.ledger.implemented) stats.push(stat(model.ledger.implemented, 'Implemented, not verified', 'warn'));
  if (model.ledger.blocked) stats.push(stat(model.ledger.blocked, 'Blocked', 'warn'));
  if (model.ledger.failed) stats.push(stat(model.ledger.failed, 'Failed', 'bad'));
  if (model.ledger.deferred + model.ledger.pending) stats.push(stat(model.ledger.deferred + model.ledger.pending, 'Not started'));
  if (model.tests.measured) {
    stats.push(stat(model.tests.passedAfter ?? 0, 'Tests passed'));
    if (model.tests.netNewTests !== undefined) stats.push(stat(model.tests.netNewTests, 'New tests (net)'));
    stats.push(stat(model.tests.preExistingFailures.length, 'Pre-existing failures'));
    stats.push(stat(model.tests.newFailures.length, 'New failures', model.tests.newFailures.length ? 'bad' : undefined));
  }
  stats.push(stat(model.files.length, 'Files changed'));
  stats.push(stat(model.rejectedClaims, 'False "done" claims caught', model.rejectedClaims ? 'warn' : undefined));
  stats.push(stat(model.criticalIssues, 'Critical issues', model.criticalIssues ? 'bad' : undefined));

  const requirements = model.requirements
    .map((r) => {
      const tone = statusTone(r.status);
      const reason = r.history[r.history.length - 1]?.reason ?? '';
      const diff = model.diffs.find((d) => d.requirementId === r.id);
      const evidence = r.evidence.slice(-12);
      const rows: string[] = [];
      rows.push(`<dt>From the request</dt><dd>${esc(r.original)}</dd>`);
      rows.push(`<dt>Priority</dt><dd>${esc(r.priority)}${r.dependsOn.length ? `, depends on ${esc(r.dependsOn.join(', '))}` : ''}</dd>`);
      if (r.acceptance.length) rows.push(`<dt>Acceptance criteria</dt><dd>${list(r.acceptance)}</dd>`);
      if (r.verification.length) {
        rows.push(
          `<dt>Verification method</dt><dd><ul class="plain">${r.verification.map((s) => `<li>${s.kind === 'command' ? `<code>${esc(s.command)}</code>` : `Human check: ${esc(s.description)}`}</li>`).join('')}</ul></dd>`,
        );
      }
      if (r.attempts) rows.push(`<dt>Attempts</dt><dd>${r.attempts}</dd>`);
      if (r.claim) rows.push(`<dt>Agent's claim</dt><dd>${esc(r.claim)}${r.claimSummary ? `. <span class="why">${esc(r.claimSummary)}</span>` : ''}</dd>`);
      if (r.blocker) rows.push(`<dt>Blocker</dt><dd>${esc(r.blocker)}</dd>`);
      if (r.changedFiles.length) rows.push(`<dt>Files</dt><dd>${r.changedFiles.map((f) => `<code>${esc(f)}</code>`).join(' ')}</dd>`);
      if (r.commits.length) rows.push(`<dt>Commits</dt><dd>${r.commits.map((c) => `<code>${esc(c.slice(0, 8))}</code>`).join(' ')}</dd>`);
      if (r.risk) rows.push(`<dt>Remaining risk</dt><dd>${esc(r.risk)}</dd>`);
      const evidenceTable = evidence.length
        ? `<h3>Evidence</h3>${table(
            ['Result', 'Check', 'Detail', 'Log'],
            evidence.map((e) => [
              badge(e.passed ? 'ok' : 'bad', e.passed ? 'Pass' : 'Fail'),
              e.command ? `<code>${esc(e.command)}</code>` : esc(e.kind),
              esc(e.summary),
              e.logFile ? `<a href="../${esc(e.logFile)}">log</a>` : '',
            ]),
          )}`
        : '<p class="why">No evidence was recorded for this requirement.</p>';
      const diffBlock = diff
        ? `<details class="sub"><summary>Show the change</summary><pre class="diff"><code>${diffHtml(diff.diff)}</code></pre>${diff.truncated ? '<p class="why">Diff shortened. See the branch for the full change.</p>' : ''}</details>`
        : '';
      return `<details class="req" id="${esc(r.id)}"${tone !== 'ok' && r.status !== 'pending' ? ' open' : ''}><summary><span class="id">${esc(r.id)}</span><span class="t">${esc(r.title)}</span>${badge(tone, STATUS_LABEL[r.status])}</summary><div class="body"><p class="why">${esc(reason)}</p><dl class="kv">${rows.join('')}</dl>${evidenceTable}${diffBlock}</div></details>`;
    })
    .join('\n');

  const sections: string[] = [];
  if (model.nextActions.length) sections.push(`<section aria-labelledby="h-next"><h2 id="h-next">Recommended next action</h2><div class="card next">${list(model.nextActions, true)}</div></section>`);
  if (model.decisions.length) sections.push(`<section aria-labelledby="h-dec"><h2 id="h-dec">Needs your decision</h2><div class="card">${list(model.decisions)}</div></section>`);
  sections.push(
    `<section aria-labelledby="h-req"><h2 id="h-req">Requirements</h2><div class="toolbar"><button type="button" data-toggle="open">Expand all</button><button type="button" data-toggle="close">Collapse all</button></div>${requirements || '<p>No requirements were recorded.</p>'}</section>`,
  );
  if (model.checks.length) {
    let body = table(
      ['Check', 'Command', 'Before the session', 'After'],
      model.checks.map((c) => [esc(c.name), `<code>${esc(c.command)}</code>`, esc(c.before), `<span class="${c.tone}">${esc(c.after)}</span>`]),
    );
    if (model.tests.preExistingFailures.length) body += `<h3>Pre-existing failures (not caused by this session)</h3>${list(model.tests.preExistingFailures)}`;
    if (model.tests.newFailures.length) body += `<h3 class="bad">New failures</h3>${list(model.tests.newFailures)}`;
    sections.push(`<section aria-labelledby="h-ba"><h2 id="h-ba">Before and after</h2>${body}</section>`);
  }
  if (model.openFindings.length) {
    sections.push(
      `<section aria-labelledby="h-open"><h2 id="h-open">Open findings</h2>${table(
        ['Severity', 'Kind', 'Finding', 'Requirement'],
        model.openFindings.map((f) => [
          badge(f.severity === 'critical' || f.severity === 'high' ? 'bad' : 'warn', f.severity),
          `<code>${esc(f.rule)}</code>`,
          esc(f.message) + (f.detail ? `<br><code>${esc(f.detail)}</code>` : ''),
          esc(f.requirementId ?? ''),
        ]),
      )}</section>`,
    );
  }
  if (model.handledFindings.length) {
    sections.push(
      `<section aria-labelledby="h-handled"><h2 id="h-handled">Caught and handled during the run</h2>${table(
        ['Kind', 'Finding', 'Outcome'],
        model.handledFindings.map((f) => [
          `<code>${esc(f.rule)}</code>`,
          esc(f.message) + (f.detail ? `<br><code>${esc(f.detail)}</code>` : ''),
          esc(f.severity === 'info' && f.resolution === 'open' ? 'noted' : f.resolution),
        ]),
      )}</section>`,
    );
  }
  const review = model.reviewRan
    ? model.reviews
        .map(
          (r) =>
            `<h3>Round ${r.round}${r.simulated ? ' (simulated reviewer)' : ''}</h3><ul class="plain">${r.verdicts.map((x) => `<li>${badge(x.verdict === 'approve' ? 'ok' : x.verdict === 'reject' ? 'bad' : 'warn', x.verdict)} <strong>${esc(x.requirementId)}</strong> ${esc(x.reason)}</li>`).join('')}${r.notes.map((n) => `<li>Note: ${esc(n)}</li>`).join('')}</ul>`,
        )
        .join('')
    : '<p>The independent review did not run.</p>';
  sections.push(`<section aria-labelledby="h-rev"><h2 id="h-rev">Independent review</h2>${review}</section>`);
  if (model.files.length) {
    const label = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', T: 'type changed' } as const;
    sections.push(
      `<section aria-labelledby="h-files"><h2 id="h-files">Files changed</h2>${table(
        ['File', 'Change', '+', '-'],
        model.files.map((f) => [`<code>${esc(f.path)}</code>`, label[f.status], String(f.added), String(f.deleted)]),
        [2, 3],
      )}</section>`,
    );
  }
  if (model.commits.length) {
    sections.push(
      `<section aria-labelledby="h-cp"><h2 id="h-cp">Checkpoints</h2><ul class="plain">${model.commits.map((c) => `<li><code>${esc(c.commit.slice(0, 8))}</code> ${esc(c.subject)}</li>`).join('')}</ul></section>`,
    );
  }
  if (model.reproduce.length) {
    sections.push(
      `<section aria-labelledby="h-repro"><h2 id="h-repro">Reproduce the verification</h2><div class="toolbar"><button type="button" data-copy="repro">Copy commands</button></div><pre><code id="repro">${esc(model.reproduce.join('\n'))}</code></pre></section>`,
    );
  }
  if (model.originalCheckout) {
    sections.push(
      `<section aria-labelledby="h-co"><h2 id="h-co">Your checkout</h2><p>${badge(model.originalCheckout.untouched ? 'ok' : 'warn', model.originalCheckout.untouched ? 'Untouched' : 'Changed')} ${esc(model.originalCheckout.detail)}</p></section>`,
    );
  }
  if (model.notes.length) sections.push(`<section aria-labelledby="h-notes"><h2 id="h-notes">Notes from planning</h2>${list(model.notes)}</section>`);
  sections.push(`<section aria-labelledby="h-lim"><h2 id="h-lim">Known limitations</h2>${list(model.limitations)}</section>`);

  const session = table(
    ['Session', ''],
    [
      ['Session id', `<code>${esc(model.sessionId)}</code>`],
      ['Started', esc(formatClock(model.startedAt))],
      ['Finished', esc(model.finishedAt ? formatClock(model.finishedAt) : 'not finished')],
      ['Resumed', `${model.resumeCount} time${model.resumeCount === 1 ? '' : 's'}`],
      ['Branch', model.branch ? `<code>${esc(model.branch)}</code>` : 'none'],
      ['Base', `<code>${esc(model.baseBranch)}</code> at <code>${esc(model.baseCommit.slice(0, 8))}</code>`],
      ['Agent', esc(`${model.provider.name}${model.provider.simulated ? ' (simulated)' : ''}`)],
      ['Agent calls', String(model.usage.providerCalls)],
    ],
  );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="generator" content="CodeByMorning ${esc(model.toolVersion)}">
<title>Morning report: ${esc(model.repoName)}</title>
<style>${CSS}</style>
</head>
<body>
<a class="skip" href="#h-req">Skip to requirements</a>
<main>
${model.provider.simulated ? '<p class="banner" role="note"><strong>Simulated agent</strong> The edits in this session were scripted, not written by an AI assistant. The verification, git operations and this report are real.</p>\n' : ''}<header class="top">${LOGO_SVG}<div><div class="name">CodeByMorning</div><div class="sub">Morning report</div></div><div class="meta">${esc(model.repoName)}<br>${esc(formatClock(model.finishedAt ?? model.generatedAt))}</div></header>
<h1>${esc(model.greetingName ? `${greetingFor(model)}, ${model.greetingName}.` : `${greetingFor(model)}.`)}</h1>
<div class="verdict">${badge(v.tone, v.label)}<span>${esc(v.sentence)}</span></div>
<ul class="stats" aria-label="Session summary">${stats.join('')}</ul>
<section aria-labelledby="h-request"><h2 id="h-request">Original request</h2><blockquote>${esc(model.request)}</blockquote></section>
${sections.join('\n')}
<section aria-labelledby="h-session"><h2 id="h-session">Session</h2>${session}</section>
<footer>Generated by CodeByMorning ${esc(model.toolVersion)} on ${esc(formatClock(model.generatedAt))}. Every figure comes from recorded session state. This file makes no network requests.</footer>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
