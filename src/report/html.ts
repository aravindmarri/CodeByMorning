import type { Requirement } from '../core/types.js';
import { formatClock, formatDuration } from '../util/time.js';
import { REJECTION_LABEL, type ReportModel, STATUS_LABEL, type Tone, greetingFor, statusTone } from './model.js';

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
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
li,dd,blockquote,td,p,summary{overflow-wrap:anywhere}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
.wrap{max-width:1000px;margin:0 auto;padding:0 24px}
main{outline:none}
header.top{display:flex;align-items:center;gap:12px;padding:20px 0 18px;border-bottom:1px solid var(--line)}
header.top .name{font-weight:650;letter-spacing:.01em}
header.top .meta{margin-left:auto;color:var(--muted);font-size:.875rem;text-align:right}
header.top .sub{color:var(--muted);font-size:.875rem}
h1{font-size:1.75rem;line-height:1.2;margin:28px 0 8px;letter-spacing:-.01em}
h2{font-size:1.15rem;margin:44px 0 12px;padding-bottom:6px;border-bottom:1px solid var(--line);scroll-margin-top:16px}
h2 .count{color:var(--muted);font-weight:500;margin-left:8px}
h3{font-size:1rem;margin:16px 0 6px}
p{margin:8px 0}
a{color:var(--info);text-underline-offset:2px}
.muted{color:var(--muted)}
code,pre,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:.875rem}
code{background:var(--code);padding:.1em .35em;border-radius:4px;word-break:break-word}
pre{background:var(--code);padding:12px 14px;border-radius:8px;overflow:auto;margin:8px 0;line-height:1.45}
pre code{background:none;padding:0}
blockquote{margin:8px 0;padding:10px 16px;border-left:4px solid var(--line);background:var(--surface);border-radius:0 8px 8px 0;white-space:pre-wrap}
blockquote.request{border-left-color:var(--sun)}
.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 10px;border-radius:999px;font-size:.8125rem;font-weight:600;white-space:nowrap;line-height:1.5}
.badge .sym{font-weight:700}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}.info{color:var(--info)}
.badge.ok{background:var(--ok-bg)}.badge.warn{background:var(--warn-bg)}.badge.bad{background:var(--bad-bg)}.badge.info{background:var(--info-bg)}
.verdict{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;margin:10px 0 4px}
.verdict .badge{font-size:.95rem;padding:5px 14px;letter-spacing:.04em}
.banner{background:var(--warn-bg);color:var(--ink);border:2px solid var(--warn);border-radius:10px;padding:12px 16px;margin:16px 0 0;overflow-wrap:anywhere}
.banner strong{color:var(--warn);text-transform:uppercase;letter-spacing:.04em;margin-right:6px}
.outcome{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:22px 0 0;padding:0;list-style:none}
.outcome li{margin:0}
.outcome a{display:block;height:100%;text-decoration:none;color:var(--ink);background:var(--surface);border:1px solid var(--line);border-top:4px solid var(--line);border-radius:10px;padding:14px 16px}
.outcome a:hover{border-color:var(--muted)}
.outcome li.ok a{border-top-color:var(--ok)}.outcome li.warn a{border-top-color:var(--warn)}.outcome li.bad a{border-top-color:var(--bad)}.outcome li.info a{border-top-color:var(--info)}
.outcome .n{display:block;font-size:2rem;font-weight:680;line-height:1.1;font-variant-numeric:tabular-nums}
.outcome .l{display:block;font-weight:600;margin-top:2px}
.outcome .d{display:block;color:var(--muted);font-size:.8125rem;margin-top:2px}
.stats{display:flex;flex-wrap:wrap;gap:6px 22px;margin:16px 0 0;padding:0;list-style:none;color:var(--muted);font-size:.875rem}
.stats strong{color:var(--ink);font-variant-numeric:tabular-nums;font-weight:650}
.stats strong.bad{color:var(--bad)}
nav.toc{margin:22px 0 0;padding:10px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);font-size:.875rem}
nav.toc ul{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0;padding:0;list-style:none}
nav.toc a{text-decoration:none}nav.toc a:hover{text-decoration:underline}
.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:14px 18px;margin:12px 0}
.card.next{border-left:4px solid var(--sun)}
.card.next ol{margin:4px 0;padding-left:22px}.card.next li{margin:6px 0}
ul.plain,ol.plain{margin:6px 0;padding-left:22px}
ul.plain li,ol.plain li{margin:4px 0}
ul.ledger{list-style:none;margin:8px 0;padding:0;border:1px solid var(--line);border-radius:10px;background:var(--surface)}
ul.ledger li{display:grid;grid-template-columns:3em 1fr auto;gap:2px 12px;align-items:baseline;padding:10px 16px;border-top:1px solid var(--line)}
ul.ledger li:first-child{border-top:0}
ul.ledger .id{font-weight:650}
ul.ledger .t{font-weight:600}
ul.ledger .why{grid-column:2/4;color:var(--muted);font-size:.875rem}
article.rej{background:var(--surface);border:1px solid var(--line);border-left:4px solid var(--bad);border-radius:10px;padding:14px 18px;margin:12px 0}
article.rej h3{margin:0 0 2px;display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
article.rej .req{color:var(--muted);font-size:.875rem;margin:0 0 6px}
article.rej dl{margin:8px 0 0;display:grid;grid-template-columns:minmax(100px,130px) 1fr;gap:8px 14px}
article.rej dt{color:var(--muted);font-size:.875rem}
article.rej dd{margin:0;min-width:0}
article.rej blockquote{margin:0;padding:6px 12px}
ul.caught{margin:0;padding:0;list-style:none}ul.caught li{margin:0 0 6px}
details.req{background:var(--surface);border:1px solid var(--line);border-radius:10px;margin:10px 0;scroll-margin-top:16px}
details.req>summary{cursor:pointer;padding:12px 16px;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;list-style:none;border-radius:10px}
details.req>summary::-webkit-details-marker{display:none}
details.req>summary::before{content:"+";width:1ch;color:var(--muted);font-family:ui-monospace,Menlo,Consolas,monospace}
details.req[open]>summary::before{content:"-"}
details.req>summary .id{font-weight:650;color:var(--muted)}
details.req>summary .t{font-weight:600;flex:1 1 240px}
details.req .body{padding:2px 18px 16px;border-top:1px solid var(--line)}
details.req:target{border-color:var(--sun)}
.why{color:var(--muted);margin:10px 0}
dl.kv{display:grid;grid-template-columns:minmax(120px,170px) 1fr;gap:6px 14px;margin:12px 0}
dl.kv dt{color:var(--muted);font-size:.875rem}
dl.kv dd{margin:0;min-width:0}
ol.evidence{list-style:none;margin:6px 0;padding:0}
ol.evidence li{display:grid;grid-template-columns:4.6em 1fr;gap:2px 10px;align-items:baseline;padding:8px 0;border-top:1px solid var(--line)}
ol.evidence li:first-child{border-top:0}
ol.evidence .what{min-width:0}
ol.evidence .s{display:block;color:var(--muted);font-size:.875rem}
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
button:hover{background:var(--code)}
:focus-visible{outline:3px solid var(--sun);outline-offset:2px;border-radius:4px}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
footer.page{margin-top:48px;padding:16px 0 40px;border-top:1px solid var(--line);color:var(--muted);font-size:.8125rem}
footer.page p{margin:4px 0}
.creator{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap;margin-top:14px}
.creator img{width:28px;height:28px;border-radius:7px;display:block}
.creator a{color:var(--muted)}.creator a:hover{color:var(--ink)}
.creator .by{color:var(--ink);font-weight:600}
.skip{position:absolute;left:-999px}
.skip:focus{left:12px;top:12px;background:var(--surface);padding:8px 12px;border-radius:6px;z-index:2}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (max-width:600px){.wrap{padding:0 14px}header.top .meta{display:none}dl.kv,article.rej dl{grid-template-columns:1fr;gap:2px 0}dl.kv dd,article.rej dd{margin-bottom:8px}h1{font-size:1.45rem}.outcome{grid-template-columns:1fr 1fr;gap:8px}.outcome a{padding:10px 12px}.outcome .n{font-size:1.6rem}ul.ledger li{grid-template-columns:2.4em 1fr;padding:10px 12px}ul.ledger li .badge{grid-column:2;justify-self:start}ul.ledger .why{grid-column:2}details.req>summary{padding:12px}details.req .body{padding:2px 12px 14px}article.rej{padding:12px 14px}th,td{padding:6px}table.stack,table.stack tbody{display:block}table.stack thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}table.stack tr{display:block;padding:6px 0;border-bottom:1px solid var(--line)}table.stack td{display:flow-root;padding:3px 0 3px 7.5em;border:0;text-align:left}table.stack td::before{content:attr(data-label);float:left;width:7em;margin-left:-7.5em;color:var(--muted);font-size:.8125rem}table.stack td:empty{display:none}}
@media print{:root{--bg:#fff;--surface:#fff;--code:#f4f4f4;--line:#ccc}body{font-size:10.5pt}nav.toc,.toolbar,button,.skip,.top-link{display:none}.wrap{max-width:none;padding:0}h2{break-after:avoid}details.req,article.rej,.outcome li,ul.ledger li,ol.evidence li{break-inside:avoid}.outcome{grid-template-columns:repeat(4,1fr)}a{color:inherit}pre,pre.diff{max-height:none;overflow:visible;white-space:pre-wrap}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{transition:none!important;animation:none!important}}
`;

const SCRIPT = `
document.querySelectorAll('[data-copy]').forEach(function(b){b.addEventListener('click',function(){var t=document.getElementById(b.getAttribute('data-copy'));if(!t||!navigator.clipboard)return;navigator.clipboard.writeText(t.textContent||'').then(function(){var o=b.textContent;b.textContent='Copied';setTimeout(function(){b.textContent=o},1500)})})});
window.addEventListener('beforeprint',function(){document.querySelectorAll('details').forEach(function(d){d.open=true})});
document.querySelectorAll('[data-toggle]').forEach(function(b){b.addEventListener('click',function(){var open=b.getAttribute('data-toggle')==='open';document.querySelectorAll('details.req').forEach(function(d){d.open=open})})});
function openTarget(){var id=decodeURIComponent(location.hash.slice(1));var el=id&&document.getElementById(id);if(!el)return;var d=el.closest('details');while(d){d.open=true;d=d.parentElement&&d.parentElement.closest('details')}}
window.addEventListener('hashchange',openTarget);openTarget();
`;

/** Status is never shown by colour alone: each tone also carries a symbol, and every badge carries a word. */
const SYMBOL: Record<Tone, string> = { ok: '\u2713', warn: '!', bad: '\u2715', info: '\u2022' };

const badge = (tone: Tone, text: string) => `<span class="badge ${tone}"><span class="sym" aria-hidden="true">${SYMBOL[tone]}</span>${esc(text)}</span>`;

const statusBadge = (status: Requirement['status']) => badge(statusTone(status), STATUS_LABEL[status]);

/** Optional extras for a rendered report. All are off by default. */
export interface ReportOptions {
  /**
   * Credits the person who built CodeByMorning in the page footer. Only the bundled sample report
   * sets it; reports written by `cbm` never include it.
   */
  creator?: {
    name: string;
    /** SVG markup of the creator's logo. It is sanitised and inlined as a data URI, so nothing is fetched. */
    logoSvg?: string;
    /** Plain https links, shown in order. Anything else is dropped. */
    links: Array<{ label: string; href: string }>;
  };
}

/**
 * Removes anything active from an SVG before it is inlined: scripts, event handlers, styles, foreign content
 * and references to anything outside the file. The result is only used as an image, which cannot run script either.
 */
export function sanitizeSvg(svg: string): string {
  const start = svg.search(/<svg[\s>]/i);
  const end = svg.toLowerCase().lastIndexOf('</svg>');
  if (start < 0 || end < start) return '';
  return svg
    .slice(start, end + 6)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|foreignObject|style|iframe|image|use)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|foreignObject|style|iframe|image|use)\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(?:xlink:)?href\s*=\s*("(?!#)[^"]*"|'(?!#)[^']*')/gi, '')
    .replace(/url\(\s*['"]?(?!#)[^)]*\)/gi, 'none');
}

const SAFE_LINK = /^https:\/\/[\w.-]+(?:\/[\w./%-]*)?$/;

function creatorFooter(creator: NonNullable<ReportOptions['creator']>): string {
  const svg = creator.logoSvg ? sanitizeSvg(creator.logoSvg) : '';
  const logo = svg ? `<img src="data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}" width="28" height="28" alt="">` : '';
  const links = creator.links
    .filter((l) => SAFE_LINK.test(l.href))
    .map((l) => `<a href="${esc(l.href)}" rel="noopener">${esc(l.label)}</a>`)
    .join(' <span aria-hidden="true">&middot;</span> ');
  return `<div class="creator">${logo}<span class="by">Built by ${esc(creator.name)}</span>${links ? `<span>${links}</span>` : ''}</div>`;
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

const logLink = (file: string | undefined, context: string) => (file ? `<a href="../${esc(file)}">log<span class="vh"> for ${esc(context)}</span></a>` : '');
const reqLink = (id: string) => `<a href="#req-${esc(id)}">${esc(id)}</a>`;

function section(id: string, title: string, body: string, count?: number): string {
  return `<section aria-labelledby="${id}"><h2 id="${id}">${esc(title)}${count !== undefined ? `<span class="count">${count}</span>` : ''}</h2>${body}</section>`;
}

/** A single self-contained HTML file: no network requests, no external fonts, works offline. */
export function renderHtml(model: ReportModel, options: ReportOptions = {}): string {
  const v = model.verdict;
  const L = model.ledger;
  const notStarted = L.deferred + L.pending;
  const stuck = L.blocked + L.failed;
  const attention = model.decisions.length;

  // The four things a reader needs first: what is done, what the engine refused, what is stuck, what needs them.
  const tile = (href: string, tone: Tone, n: string | number, label: string, detail: string) =>
    `<li class="${tone}"><a href="${href}"><span class="n">${esc(n)}</span><span class="l"><span aria-hidden="true">${SYMBOL[tone]} </span>${esc(label)}</span><span class="d">${esc(detail)}</span></a></li>`;
  const tiles = [
    tile(
      '#h-ledger',
      L.verified > 0 ? 'ok' : 'info',
      `${L.verified}/${L.total}`,
      'Verified',
      L.partiallyVerified ? `${L.partiallyVerified} more partially verified` : 'by checks the engine ran itself',
    ),
    tile(
      model.rejectedAttempts.length ? '#h-rejected' : '#h-ledger',
      model.rejectedClaims ? 'bad' : 'info',
      model.rejectedClaims,
      'False "done" claims caught',
      model.rejectedClaims ? 'refused by verification' : 'no claim was refused',
    ),
    tile('#h-ledger', stuck ? 'warn' : 'info', stuck, L.failed ? 'Blocked or failed' : 'Blocked', stuck ? 'cannot finish without you' : 'nothing is stuck'),
    tile(attention ? '#h-attention' : '#h-ledger', attention ? 'warn' : 'ok', attention, 'Need your attention', attention ? 'decisions and human checks' : 'nothing is waiting on you'),
  ];

  const facts: string[] = [`<li><strong>${esc(formatDuration(model.productiveMs))}</strong> productive</li>`];
  if (model.tests.measured) {
    facts.push(`<li><strong>${esc(model.tests.passedAfter ?? 0)}</strong> tests passed</li>`);
    if (model.tests.netNewTests !== undefined) facts.push(`<li><strong>${esc(model.tests.netNewTests)}</strong> new tests (net)</li>`);
    facts.push(`<li><strong${model.tests.newFailures.length ? ' class="bad"' : ''}>${model.tests.newFailures.length}</strong> new failures</li>`);
    facts.push(`<li><strong>${model.tests.preExistingFailures.length}</strong> pre-existing failures</li>`);
  }
  facts.push(`<li><strong>${model.files.length}</strong> files changed <span class="mono">+${model.linesAdded} / -${model.linesDeleted}</span></li>`);
  facts.push(`<li><strong${model.criticalIssues ? ' class="bad"' : ''}>${model.criticalIssues}</strong> critical issues</li>`);
  if (L.implemented) facts.push(`<li><strong>${L.implemented}</strong> implemented, not verified</li>`);
  if (notStarted) facts.push(`<li><strong>${notStarted}</strong> not started</li>`);

  const toc: Array<[string, string]> = [];
  const sections: string[] = [];

  if (model.nextActions.length) {
    toc.push(['h-next', 'Next actions']);
    sections.push(section('h-next', 'Next actions', `<div class="card next"><ol>${model.nextActions.map((a) => `<li>${esc(a)}</li>`).join('')}</ol></div>`));
  }

  toc.push(['h-request', 'Request']);
  sections.push(section('h-request', 'What was requested', `<blockquote class="request">${esc(model.request)}</blockquote>`));

  toc.push(['h-ledger', 'Outcome']);
  const ledger = model.requirements.length
    ? `<ul class="ledger">${model.requirements
        .map(
          (r) =>
            `<li><span class="id">${reqLink(r.id)}</span><span class="t">${esc(r.title)}</span>${statusBadge(r.status)}<span class="why">${esc(r.history[r.history.length - 1]?.reason ?? '')}</span></li>`,
        )
        .join('')}</ul>`
    : '<p>No requirements were recorded.</p>';
  sections.push(section('h-ledger', 'Outcome by requirement', ledger));

  if (model.rejectedAttempts.length) {
    toc.push(['h-rejected', 'Claims rejected']);
    const cards = model.rejectedAttempts
      .map((a, i) => {
        const context = `${a.requirementId} attempt ${a.attempt}`;
        const caught = a.caughtBy.length
          ? `<ul class="caught">${a.caughtBy
              .map((c) =>
                c.kind === 'finding'
                  ? `<li>${badge('bad', 'Integrity')} ${esc(c.summary)}${c.rule ? ` <code>${esc(c.rule)}</code>` : ''}${c.detail ? `<br><code>${esc(c.detail)}</code>` : ''}</li>`
                  : `<li>${badge('bad', 'Fail')} ${c.command ? `<code>${esc(c.command)}</code> ` : ''}${esc(c.summary)}${c.logFile ? ` (${logLink(c.logFile, context)})` : ''}</li>`,
              )
              .join('')}</ul>`
          : `<p>${esc(REJECTION_LABEL[a.outcome])}.</p>`;
        return `<article class="rej" aria-labelledby="rej-${i + 1}"><h3 id="rej-${i + 1}">${badge('bad', 'Rejected')}<span>${reqLink(a.requirementId)} attempt ${a.attempt}: ${esc(REJECTION_LABEL[a.outcome])}</span></h3><p class="req">${esc(a.requirementTitle)}</p><dl><dt>Agent claimed</dt><dd><blockquote>${esc(a.claim)}</blockquote></dd><dt>Caught by</dt><dd>${caught}</dd><dt>Afterwards</dt><dd>${statusBadge(a.finalStatus)}</dd></dl></article>`;
      })
      .join('');
    sections.push(
      section(
        'h-rejected',
        'Claims rejected',
        `<p class="muted">The agent reported each of these attempts as complete. The engine ran the checks itself, found otherwise, and did not accept the work.</p>${cards}`,
        model.rejectedAttempts.length,
      ),
    );
  }

  if (model.decisions.length) {
    toc.push(['h-attention', 'Needs you']);
    sections.push(section('h-attention', 'Needs your attention', `<div class="card">${list(model.decisions)}</div>`, model.decisions.length));
  }

  const requirements = model.requirements
    .map((r) => {
      const tone = statusTone(r.status);
      const reason = r.history[r.history.length - 1]?.reason ?? '';
      const diff = model.diffs.find((d) => d.requirementId === r.id);
      const evidence = r.evidence.slice(-12);
      const rows: string[] = [];
      rows.push(`<dt>From the request</dt><dd>${esc(r.original)}</dd>`);
      rows.push(`<dt>Priority</dt><dd>${esc(r.priority)}${r.dependsOn.length ? `, depends on ${r.dependsOn.map(reqLink).join(', ')}` : ''}</dd>`);
      if (r.acceptance.length) rows.push(`<dt>Acceptance criteria</dt><dd>${list(r.acceptance)}</dd>`);
      if (r.verification.length) {
        rows.push(
          `<dt>Verification method</dt><dd><ul class="plain">${r.verification.map((s) => `<li>${s.kind === 'command' ? `<code>${esc(s.command)}</code>` : `Human check: ${esc(s.description)}`}</li>`).join('')}</ul></dd>`,
        );
      }
      if (r.attempts) {
        const rejected = model.rejectedAttempts.filter((a) => a.requirementId === r.id).length;
        rows.push(`<dt>Attempts</dt><dd>${r.attempts}${rejected ? `, <a href="#h-rejected">${rejected} rejected</a>` : ''}</dd>`);
      }
      if (r.claim) rows.push(`<dt>Agent's claim</dt><dd>${esc(r.claim)}${r.claimSummary ? `. <span class="muted">${esc(r.claimSummary)}</span>` : ''}</dd>`);
      if (r.blocker) rows.push(`<dt>Blocker</dt><dd>${esc(r.blocker)}</dd>`);
      if (r.changedFiles.length) rows.push(`<dt>Files</dt><dd>${r.changedFiles.map((f) => `<code>${esc(f)}</code>`).join(' ')}</dd>`);
      if (r.commits.length) rows.push(`<dt>Commits</dt><dd>${r.commits.map((c) => `<code>${esc(c.slice(0, 8))}</code>`).join(' ')}</dd>`);
      if (r.risk) rows.push(`<dt>Remaining risk</dt><dd>${esc(r.risk)}</dd>`);
      const evidenceList = evidence.length
        ? `<h3>Evidence <span class="muted">(${r.evidence.length > evidence.length ? `${evidence.length} most recent of ${r.evidence.length}` : evidence.length}, oldest first)</span></h3><ol class="evidence">${evidence
            .map(
              (e, i) =>
                `<li>${badge(e.passed ? 'ok' : 'bad', e.passed ? 'Pass' : 'Fail')}<span class="what">${e.command ? `<code>${esc(e.command)}</code>` : esc(e.kind)}${e.logFile ? ` ${logLink(e.logFile, `${r.id} evidence ${i + 1}`)}` : ''}<span class="s">${esc(e.summary)}</span></span></li>`,
            )
            .join('')}</ol>`
        : '<p class="why">No evidence was recorded for this requirement.</p>';
      const diffBlock = diff
        ? `<details class="sub"><summary>Show the change</summary><pre class="diff"><code>${diffHtml(diff.diff)}</code></pre>${diff.truncated ? '<p class="why">Diff shortened. See the branch for the full change.</p>' : ''}</details>`
        : '';
      return `<details class="req" id="req-${esc(r.id)}"${tone !== 'ok' && r.status !== 'pending' ? ' open' : ''}><summary><span class="id">${esc(r.id)}</span><span class="t">${esc(r.title)}</span>${statusBadge(r.status)}</summary><div class="body"><p class="why">${esc(reason)}</p><dl class="kv">${rows.join('')}</dl>${evidenceList}${diffBlock}</div></details>`;
    })
    .join('\n');
  toc.push(['h-req', 'Evidence']);
  sections.push(
    section(
      'h-req',
      'Requirements and evidence',
      `<div class="toolbar"><button type="button" data-toggle="open">Expand all</button><button type="button" data-toggle="close">Collapse all</button></div>${requirements || '<p>No requirements were recorded.</p>'}`,
    ),
  );

  if (model.checks.length) {
    toc.push(['h-ba', 'Before and after']);
    let body = table(
      ['Check', 'Command', 'Before the session', 'After'],
      model.checks.map((c) => [esc(c.name), `<code>${esc(c.command)}</code>`, esc(c.before), `<span class="${c.tone}"><span aria-hidden="true">${SYMBOL[c.tone]} </span>${esc(c.after)}</span>`]),
    );
    if (model.tests.preExistingFailures.length) body += `<h3>Pre-existing failures (not caused by this session)</h3>${list(model.tests.preExistingFailures)}`;
    if (model.tests.newFailures.length) body += `<h3 class="bad">New failures</h3>${list(model.tests.newFailures)}`;
    sections.push(section('h-ba', 'Before and after', body));
  }
  if (model.openFindings.length) {
    toc.push(['h-open', 'Open findings']);
    sections.push(
      section(
        'h-open',
        'Open findings',
        table(
          ['Severity', 'Kind', 'Finding', 'Requirement'],
          model.openFindings.map((f) => [
            badge(f.severity === 'critical' || f.severity === 'high' ? 'bad' : 'warn', f.severity),
            `<code>${esc(f.rule)}</code>`,
            esc(f.message) + (f.detail ? `<br><code>${esc(f.detail)}</code>` : ''),
            f.requirementId ? reqLink(f.requirementId) : '',
          ]),
        ),
        model.openFindings.length,
      ),
    );
  }
  if (model.handledFindings.length) {
    toc.push(['h-handled', 'Caught and handled']);
    sections.push(
      section(
        'h-handled',
        'Caught and handled during the run',
        table(
          ['Kind', 'Finding', 'Outcome'],
          model.handledFindings.map((f) => [
            `<code>${esc(f.rule)}</code>`,
            esc(f.message) + (f.detail ? `<br><code>${esc(f.detail)}</code>` : ''),
            esc(f.severity === 'info' && f.resolution === 'open' ? 'noted' : f.resolution),
          ]),
        ),
      ),
    );
  }
  const review = model.reviewRan
    ? model.reviews
        .map(
          (r) =>
            `<h3>Round ${r.round}${r.simulated ? ' (simulated reviewer)' : ''}</h3><ul class="plain">${r.verdicts
              .map((x) => `<li>${badge(x.verdict === 'approve' ? 'ok' : x.verdict === 'reject' ? 'bad' : 'warn', x.verdict)} <strong>${esc(x.requirementId)}</strong> ${esc(x.reason)}</li>`)
              .join('')}${r.notes.map((n) => `<li>Note: ${esc(n)}</li>`).join('')}</ul>`,
        )
        .join('')
    : '<p>The independent review did not run.</p>';
  toc.push(['h-rev', 'Review']);
  sections.push(section('h-rev', 'Independent review', review));
  if (model.files.length) {
    const label = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', T: 'type changed' } as const;
    toc.push(['h-files', 'Files']);
    sections.push(
      section(
        'h-files',
        'Files changed',
        table(
          ['File', 'Change', '+', '-'],
          model.files.map((f) => [`<code>${esc(f.path)}</code>`, label[f.status], String(f.added), String(f.deleted)]),
          [2, 3],
        ),
        model.files.length,
      ),
    );
  }
  if (model.commits.length) {
    sections.push(section('h-cp', 'Checkpoints', `<ul class="plain">${model.commits.map((c) => `<li><code>${esc(c.commit.slice(0, 8))}</code> ${esc(c.subject)}</li>`).join('')}</ul>`));
  }
  if (model.reproduce.length) {
    toc.push(['h-repro', 'Reproduce']);
    sections.push(
      section(
        'h-repro',
        'Reproduce the verification',
        `<div class="toolbar"><button type="button" data-copy="repro">Copy commands</button></div><pre><code id="repro">${esc(model.reproduce.join('\n'))}</code></pre>`,
      ),
    );
  }
  if (model.originalCheckout) {
    sections.push(
      section(
        'h-co',
        'Your checkout',
        `<p>${badge(model.originalCheckout.untouched ? 'ok' : 'warn', model.originalCheckout.untouched ? 'Untouched' : 'Changed')} ${esc(model.originalCheckout.detail)}</p>`,
      ),
    );
  }
  if (model.notes.length) sections.push(section('h-notes', 'Notes from planning', list(model.notes)));
  toc.push(['h-lim', 'Limitations']);
  sections.push(section('h-lim', 'Known limitations', list(model.limitations)));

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
  toc.push(['h-session', 'Session']);
  sections.push(section('h-session', 'Session', session));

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
<a class="skip" href="#main">Skip to the report</a>
<div class="wrap">
${model.provider.simulated ? '<p class="banner" role="note"><strong>Simulated agent</strong> The edits in this session were scripted, not written by an AI assistant. The verification, git operations and this report are real.</p>\n' : ''}<header class="top">${LOGO_SVG}<div><div class="name">CodeByMorning</div><div class="sub">Morning report</div></div><div class="meta">${esc(model.repoName)}<br>${esc(formatClock(model.finishedAt ?? model.generatedAt))}</div></header>
<main id="main" tabindex="-1">
<h1>${esc(model.greetingName ? `${greetingFor(model)}, ${model.greetingName}.` : `${greetingFor(model)}.`)}</h1>
<div class="verdict">${badge(v.tone, v.label)}<span>${esc(v.sentence)}</span></div>
<ul class="outcome" aria-label="Outcome at a glance">${tiles.join('')}</ul>
<ul class="stats" aria-label="Session figures">${facts.join('')}</ul>
<nav class="toc" aria-label="On this page"><ul>${toc.map(([id, label]) => `<li><a href="#${id}">${esc(label)}</a></li>`).join('')}</ul></nav>
${sections.join('\n')}
</main>
<footer class="page"><p>Generated by CodeByMorning ${esc(model.toolVersion)} on ${esc(formatClock(model.generatedAt))}. Every figure comes from recorded session state.</p><p>This file works offline and makes no network requests: no fonts, images or scripts are loaded from anywhere else.</p>${options.creator ? creatorFooter(options.creator) : ''}<p class="top-link"><a href="#main">Back to top</a></p></footer>
</div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
