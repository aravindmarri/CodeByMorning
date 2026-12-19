#!/usr/bin/env node
// Record the real demo and render it as an animated terminal SVG (and, optionally, a PNG).
//
//   node examples/record-demo.mjs                              run "cbm demo --fast", write assets/demo.svg
//   node examples/record-demo.mjs --save-capture run.json      also keep the raw capture (JSON + .txt)
//   node examples/record-demo.mjs --from run.json              render again from a saved capture, no new run
//   node examples/record-demo.mjs --png                        also write assets/demo-final.png (needs Python 3
//                                                              with Pillow; not a dependency of the package)
//   node examples/record-demo.mjs --out <dir>                  write the images somewhere other than assets/
//
// What is real: every terminal line in the image is a line the CLI printed, byte for byte, in a
// real run of "cbm demo --fast" (NO_COLOR=1) made by this script. Lines are only selected, coloured
// and, when too long for the frame, wrapped at a space; never edited. The script checks this before
// it writes anything and fails if the demo's output no longer contains a line it expects.
// What is not real: the demo's assistant is scripted (the demo says so on screen), and the
// animation's timing is the real run's order and spacing compressed to about 20 seconds. Outside the
// terminal, the image adds a headline ("2 false claims caught · 3/4 verified · 1 blocked"), small
// tags beside rejected and blocked lines, and a footer; the headline's numbers are read from the run
// and cross-checked, and the script fails if it cannot derive them.
// Without animation (or with reduced motion) the SVG shows the complete final frame.
// Rendering from the same capture always gives the same bytes.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const COMMAND = ['demo', '--fast'];

// ------------------------------------------------------------------ options

function option(name) {
  const i = process.argv.indexOf(name);
  if (i === -1) return undefined;
  const value = process.argv[i + 1];
  if (!value || value.startsWith('--')) fail(`${name} needs a value.`);
  return value;
}
function fail(message) {
  console.error(`record-demo: ${message}`);
  process.exit(1);
}
const known = new Set(['--save-capture', '--from', '--png', '--out']);
for (const arg of process.argv.slice(2)) if (arg.startsWith('--') && !known.has(arg)) fail(`unknown option ${arg}`);
const outDir = resolve(option('--out') ?? join(root, 'assets'));
const from = option('--from');
const saveCapture = option('--save-capture');
const wantPng = process.argv.includes('--png');

// ------------------------------------------------------------------ capture

/** Run the demo exactly as a user would, with colour off, and timestamp every line of stdout. */
async function capture() {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.FORCE_COLOR;
  delete env.NODE_TEST_CONTEXT;
  const started = Date.now();
  const child = spawn(process.execPath, [join(root, 'bin', 'cbm.js'), ...COMMAND], { cwd: tmpdir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [];
  let pending = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    pending += chunk;
    const parts = pending.split(/\r?\n/);
    pending = parts.pop() ?? '';
    const ms = Date.now() - started;
    for (const text of parts) lines.push({ ms, text });
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const code = await new Promise((done) => child.on('close', done));
  if (pending) lines.push({ ms: Date.now() - started, text: pending });
  if (code !== 0) fail(`"cbm ${COMMAND.join(' ')}" exited with ${code}.\n${stderr}`);
  return { command: `cbm ${COMMAND.join(' ')}`, node: process.version, platform: process.platform, recordedAt: new Date(started).toISOString(), exitCode: code, lines };
}

/** The demo leaves its sample project in a new temporary folder; remove it, and only it. */
function removeSampleProject(run) {
  const line = run.lines.find((l) => /^ {2}Sample project {2}/.test(l.text));
  const dir = line?.text.replace(/^ {2}Sample project {2}/, '').trim();
  if (dir && resolve(dir).startsWith(resolve(tmpdir()) + sep) && basename(dir).startsWith('cbm-demo-')) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

// ------------------------------------------------------------------ selection

// Each entry picks one real line by pattern. `last` picks the last match instead of the first.
// `mark` highlights the row: 'bad' for a rejected claim, 'warn' for a blocked requirement, 'note' for the verdict.
const PICK = [
  { re: /^ {2}CodeByMorning demo$/, style: 'title' },
  { re: /^ {2}─+$/, style: 'muted' },
  { re: /^ {2}A real session on a throwaway sample project\./ },
  { re: /^ {2}edits\); the worktree, test runs/ },
  { blank: true },
  { re: /^ {2}\d\d:\d\d:\d\d • Session started/ },
  { re: /^ {2}\d\d:\d\d:\d\d • Working in an isolated worktree/ },
  { re: /^ {2}\d\d:\d\d:\d\d • Pre-existing failures recorded/ },
  { re: /^ {2}\d\d:\d\d:\d\d • R1 .*: attempt 1\.$/ },
  { re: /^ {2}\d\d:\d\d:\d\d ✗ R1: claimed "complete", rejected by integrity checks: .*skipped test/, mark: 'bad' },
  { re: /^ {2}\d\d:\d\d:\d\d ✓ R1 verified/ },
  { re: /^ {2}\d\d:\d\d:\d\d ✗ R2: claimed "complete", but verification failed/, mark: 'bad' },
  { re: /^ {2}\d\d:\d\d:\d\d ✓ R2 verified/ },
  { re: /^ {2}\d\d:\d\d:\d\d ! R3: reverted .*out-of-scope change/ },
  { re: /^ {2}\d\d:\d\d:\d\d ! R4 blocked:/, mark: 'warn' },
  { re: /^ {2}\d\d:\d\d:\d\d ! R3: the reviewer disagrees/ },
  { re: /^ {2}\d\d:\d\d:\d\d ✓ R3 verified/, last: true },
  { re: /^ {2}\d\d:\d\d:\d\d ✓ Session finished\.$/ },
  { blank: true, summary: true },
  { re: /^ {2}SIMULATED AGENT / },
  { re: /^ {2}Requirements +\d+$/ },
  { re: /^ {2}Verified +\d+$/ },
  { re: /^ {2}Blocked +\d+$/ },
  { re: /^ {2}New failures +\d+$/ },
  { re: /^ {2}False "done" claims +\d+$/ },
  { blank: true },
  { re: /^ {2}[A-Z][A-Z ]+[A-Z]$/, after: /^ {2}Critical issues +\d+$/, style: 'verdict', mark: 'note' },
  { re: /^ {2}\d+ of \d+ requirements are verified\./, mark: 'note' },
  { re: /^ {2}✓ Your own checkout was not touched\.$/ },
];

function select(run) {
  const texts = run.lines.map((l) => l.text);
  const picked = [];
  for (const pick of PICK) {
    if (pick.blank) {
      picked.push({ text: '', ms: null, summary: Boolean(pick.summary) });
      continue;
    }
    const start = pick.after ? texts.findIndex((t) => pick.after.test(t)) + 1 : 0;
    if (pick.after && start === 0) fail(`the demo output has no line matching ${pick.after}`);
    const indexes = texts.map((t, i) => (i >= start && pick.re.test(t) ? i : -1)).filter((i) => i >= 0);
    if (indexes.length === 0) fail(`the demo output has no line matching ${pick.re}; update PICK in ${basename(fileURLToPath(import.meta.url))}`);
    const i = pick.last ? indexes[indexes.length - 1] : indexes[0];
    picked.push({ text: texts[i], ms: run.lines[i].ms, index: i, style: pick.style, mark: pick.mark });
  }
  for (let k = 1; k < picked.length; k++) {
    if (picked[k].index !== undefined && picked[k - 1].index !== undefined && picked[k].index < picked[k - 1].index) fail(`selected lines are out of order: ${JSON.stringify(picked[k - 1].text)} then ${JSON.stringify(picked[k].text)}`);
  }
  return picked;
}


// ------------------------------------------------------------------ headline numbers

/** A number from one of the captured summary lines, such as "  Verified                  3". */
function stat(run, label) {
  const lines = run.lines.filter((l) => new RegExp(`^ {2}${label} +\\d+$`).test(l.text));
  if (lines.length !== 1) fail(`expected exactly one "${label}" summary line in the demo output, found ${lines.length}`);
  return Number(lines[0].text.trim().split(/ +/).pop());
}

/**
 * The numbers in the headline, taken from the captured run and cross-checked two ways, so the
 * caption can never say something the run did not show:
 *   false claims  = the "False "done" claims" summary line = the number of "✗ Rn: claimed "complete"" event lines
 *   verified/total = the "Verified" / "Requirements" summary lines = the "N of M requirements are verified." line
 *   blocked        = the "Blocked" summary line = the number of "! Rn blocked:" event lines
 */
function headline(run) {
  const texts = run.lines.map((l) => l.text);
  const falseClaims = stat(run, 'False "done" claims');
  const verified = stat(run, 'Verified');
  const total = stat(run, 'Requirements');
  const blocked = stat(run, 'Blocked');
  const rejectedEvents = texts.filter((t) => /^ {2}\d\d:\d\d:\d\d ✗ R\d+: claimed "complete"/.test(t)).length;
  const blockedEvents = texts.filter((t) => /^ {2}\d\d:\d\d:\d\d ! R\d+ blocked:/.test(t)).length;
  const ratio = texts.map((t) => /^ {2}(\d+) of (\d+) requirements are verified\./.exec(t)).find(Boolean);
  if (!ratio) fail('the demo output has no "N of M requirements are verified." line');
  if (rejectedEvents !== falseClaims) fail(`the summary counts ${falseClaims} false "done" claims but the event log shows ${rejectedEvents} rejected claims`);
  if (blockedEvents !== blocked) fail(`the summary counts ${blocked} blocked requirements but the event log shows ${blockedEvents}`);
  if (Number(ratio[1]) !== verified || Number(ratio[2]) !== total) fail(`"${ratio[0].trim()}" disagrees with the summary (${verified} of ${total})`);
  if (falseClaims < 1) fail('the demo caught no false claims; the headline would be misleading');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  return { falseClaims, verified, total, blocked, parts: [
    { t: `${plural(falseClaims, 'false claim', 'false claims')} caught`, c: 'bad' },
    { t: `${verified}/${total} verified`, c: 'ok' },
    { t: `${blocked} blocked`, c: 'warn' },
  ] };
}

// ------------------------------------------------------------------ layout

const COLS = 72; // narrow enough that the text stays legible when GitHub scales the image to a phone
const C = {
  page: '#0e1420',
  panel: '#151d2c',
  border: '#2a3547',
  ink: '#e8ecf2',
  muted: '#a3afc0',
  sun: '#f0b04a',
  ok: '#6fd49a',
  warn: '#f0c060',
  bad: '#ff9a90',
  markBad: '#3a1f27',
  markWarn: '#2f2818',
  markNote: '#33291a',
};
const MARKS = {
  bad: { fill: C.markBad, rule: C.bad, tag: 'CLAIM REJECTED' },
  warn: { fill: C.markWarn, rule: C.warn, tag: 'BLOCKED' },
  note: { fill: C.markNote, rule: C.sun, tag: null },
};

/** Split a line into coloured runs. Colour is presentation only: the runs always join back into the original text. */
function colour(text, style) {
  if (style === 'title') return [{ t: text, c: C.ink, b: true }];
  if (style === 'muted') return [{ t: text, c: C.muted }];
  if (style === 'verdict') return [{ t: text, c: C.warn, b: true }];
  let m = /^( {2}\d\d:\d\d:\d\d )([•✓✗!])( .*)$/.exec(text);
  if (m) {
    const sym = { '•': C.muted, '✓': C.ok, '✗': C.bad, '!': C.warn }[m[2]];
    return [
      { t: m[1], c: C.muted },
      { t: m[2], c: sym, b: m[2] !== '•' },
      { t: m[3], c: C.ink },
    ];
  }
  if ((m = /^( {2})(✓)( .*)$/.exec(text))) return [{ t: m[1], c: C.ink }, { t: m[2], c: C.ok, b: true }, { t: m[3], c: C.ink }];
  if ((m = /^( {2})(SIMULATED AGENT)( .*)$/.exec(text))) return [{ t: m[1], c: C.ink }, { t: m[2], c: C.warn, b: true }, { t: m[3], c: C.muted }];
  if ((m = /^( {2}[A-Za-z" ]+?)( +)(\d+)$/.exec(text))) return [{ t: m[1] + m[2], c: C.muted }, { t: m[3], c: C.ink, b: true }];
  if ((m = /^(.*)(The agent is simulated)(.*)$/.exec(text))) return [{ t: m[1], c: C.muted }, { t: m[2], c: C.warn }, { t: m[3], c: C.muted }];
  return [{ t: text, c: text.startsWith('  edits);') ? C.muted : C.ink }];
}

const isEvent = (text) => /^ {2}\d\d:\d\d:\d\d [•✓✗!] /.test(text);

/**
 * Wrap a line at spaces to fit `cols`, continuing under the message text, with rows of similar length
 * (no one-word orphan rows). Joining the rows with one space gives the line back.
 */
function wrap(text, cols = COLS) {
  if (text.length <= cols) return [text];
  const rows = greedy(text, cols);
  for (let width = Math.ceil(text.length / rows.length); width < cols; width++) {
    const balanced = greedy(text, width);
    if (balanced.length === rows.length && balanced.every((r) => r.length <= cols)) return balanced;
  }
  return rows;
}

function greedy(text, cols) {
  const indent = isEvent(text) ? 13 : 2;
  const rows = [];
  let rest = text;
  let first = true;
  while (rest.length > (first ? cols : cols - indent)) {
    const width = first ? cols : cols - indent;
    const cut = rest.lastIndexOf(' ', width);
    if (cut <= (first ? indent : 0)) break;
    rows.push(rest.slice(0, cut));
    rest = rest.slice(cut + 1);
    first = false;
  }
  rows.push(rest);
  return rows.map((r, i) => (i === 0 ? r : ' '.repeat(indent) + r));
}

/** Split coloured runs across wrapped rows. */
function splitRuns(runs, rows, indent) {
  const out = [];
  let offset = 0;
  const full = runs.map((r) => r.t).join('');
  for (const [i, row] of rows.entries()) {
    const body = i === 0 ? row : row.slice(indent);
    const start = i === 0 ? 0 : full.indexOf(body, offset);
    const end = start + body.length;
    const pieces = i === 0 ? [] : [{ t: ' '.repeat(indent), c: C.ink }];
    let pos = 0;
    for (const run of runs) {
      const a = Math.max(start, pos);
      const b = Math.min(end, pos + run.t.length);
      if (b > a) pieces.push({ ...run, t: full.slice(a, b) });
      pos += run.t.length;
    }
    out.push(pieces);
    offset = end;
  }
  return out;
}

// Timeline (seconds). The headline is on screen from frame 0; the command and banner follow at once,
// the events are spread over EVENTS in their real proportions, then the summary is typed out line by
// line. The final frame holds (no loop), and it is also what a viewer without animation sees.
const PROMPT_AT = 0.15;
const BANNER_AT = 0.45;
const EVENTS = [1.1, 14.5];
const SUMMARY_AT = 15.6;
const SUMMARY_STEP = 0.28;

function layout(run) {
  const picked = select(run);
  const events = picked.filter((p) => isEvent(p.text ?? ''));
  const first = events[0].ms;
  const span = Math.max(1, events[events.length - 1].ms - first);
  const rows = [{ runs: [{ t: '$ ', c: C.sun, b: true }, { t: run.command, c: C.ink, b: true }], at: PROMPT_AT, source: null }];
  let summaryAt = null;
  let banner = 0;
  for (const p of picked) {
    let at;
    if (p.summary) summaryAt = SUMMARY_AT;
    if (p.ms === null) at = summaryAt ?? BANNER_AT;
    else if (summaryAt !== null) at = summaryAt += SUMMARY_STEP;
    else if (isEvent(p.text)) at = EVENTS[0] + ((p.ms - first) / span) * (EVENTS[1] - EVENTS[0]);
    else at = BANNER_AT + 0.1 * banner++;
    at = Math.round(at * 100) / 100;
    if (p.text === '') {
      rows.push({ runs: [], at, source: '' });
      continue;
    }
    // A tagged line wraps narrower, so its tag always has room on the right of every row.
    const tag = p.mark && MARKS[p.mark].tag;
    const wrapped = wrap(p.text, tag ? COLS - Math.ceil((tagWidth(tag) + TAG.gap) / CHAR) : COLS);
    const parts = splitRuns(colour(p.text, p.style), wrapped, isEvent(p.text) ? 13 : 2);
    parts.forEach((runs, i) => rows.push({ runs, at, mark: p.mark, source: i === 0 ? p.text : null, cont: i > 0 }));
  }
  verify(run, rows);
  return rows;
}

/** Every row must be real output: rejoin wrapped rows and compare them with the captured lines. */
function verify(run, rows) {
  const captured = new Set(run.lines.map((l) => l.text));
  let current = null;
  const check = () => {
    if (current !== null && !captured.has(current)) fail(`refusing to render a line that the demo did not print: ${JSON.stringify(current)}`);
  };
  for (const row of rows.slice(1)) {
    const text = row.runs.map((r) => r.t).join('');
    if (row.cont) current += ` ${text.trimStart()}`;
    else {
      check();
      current = text;
    }
  }
  check();
}

// ------------------------------------------------------------------ scene

// The frame is drawn from one list of shapes, so the animated SVG and the still PNG cannot drift apart.
const FONT = 14;
const LINE = 20;
const CHAR = 8.5; // generous monospace advance at 14 px, so the frame fits the widest common fonts
const PAD = 20;
const GUTTER = 24; // left of the text: room for the annotation rule
const BAR = 30;
const MARGIN = 20;
const TEXT_W = COLS * CHAR;
const PANEL_W = GUTTER + TEXT_W + PAD;
const W = PANEL_W + MARGIN * 2;
const HEAD = { size: 21, y: MARGIN + 22, subSize: 14, subY: MARGIN + 46, gap: 22 };
const TAG = { size: 10, h: 16, pad: 7, advance: 6.9, gap: 12 }; // advance: per-letter width of the bold caps label, with tracking
const tagWidth = (label) => Math.round(label.length * TAG.advance + TAG.pad * 2);
const DISCLOSURE = 'Scripted assistant \u00b7 real checks, real git';
const CREDIT = 'Built by Aravind Marri';
const FOOT = 'Every terminal line is unedited output from the recorded run.';
const SEP = '  \u00b7  ';

/** A run of rows with the same mark forms one annotated block. */
function blocks(rows) {
  const out = [];
  rows.forEach((row, i) => {
    if (!row.mark) return;
    if (i > 0 && rows[i - 1].mark === row.mark) out[out.length - 1].n++;
    else out.push({ i, n: 1, mark: row.mark, at: row.at });
  });
  return out;
}

function scene(rows, head) {
  const panelX = MARGIN;
  const panelY = HEAD.subY + HEAD.gap;
  const panelH = BAR + PAD + rows.length * LINE + PAD - 4;
  const textX = panelX + GUTTER;
  const firstY = panelY + BAR + PAD + 10;
  const footY = panelY + panelH + 28;
  const H = footY + 18;
  const items = [];
  const rowY = (i) => firstY + i * LINE;

  items.push({ k: 'rect', x: 0, y: 0, w: W, h: H, fill: C.page });
  // Headline: a caption about the run, outside the terminal, present from the first frame.
  const runs = [];
  head.parts.forEach((p, i) => {
    if (i) runs.push({ t: SEP, c: C.muted, b: false });
    runs.push({ t: p.t, c: C[p.c], b: true });
  });
  items.push({ k: 'sans', x: panelX, y: HEAD.y, size: HEAD.size, runs });
  items.push({ k: 'sans', x: panelX, y: HEAD.subY, size: HEAD.subSize, runs: [{ t: DISCLOSURE, c: C.muted }] });

  items.push({ k: 'rect', x: panelX + 0.5, y: panelY + 0.5, w: PANEL_W - 1, h: panelH - 1, r: 10, fill: C.panel, stroke: C.border });
  items.push({ k: 'rect', x: panelX + 1, y: panelY + BAR, w: PANEL_W - 2, h: 1, fill: C.border });
  [C.bad, C.warn, C.ok].forEach((c, i) => items.push({ k: 'dot', x: panelX + 18 + i * 18, y: panelY + BAR / 2, r: 5.5, fill: c, o: 0.55 }));

  for (const b of blocks(rows)) {
    const m = MARKS[b.mark];
    const top = rowY(b.i) - LINE + 5;
    items.push({ k: 'rect', x: panelX + 8, y: top, w: PANEL_W - 16, h: b.n * LINE, r: 3, fill: m.fill, at: b.at, cls: 'r' });
    items.push({ k: 'rect', x: panelX + 8, y: top, w: 3, h: b.n * LINE, fill: m.rule, at: b.at, cls: 'g' });
    if (m.tag) {
      const last = rows[b.i + b.n - 1].runs.map((r) => r.t).join('');
      const w = tagWidth(m.tag);
      const x = textX + TEXT_W - w;
      if (textX + last.length * CHAR + TAG.gap > x) fail(`no room for the "${m.tag}" tag beside ${JSON.stringify(last.trim())}`);
      const y = rowY(b.i + b.n - 1) - 13;
      items.push({ k: 'tag', x, y, w, h: TAG.h, fill: m.rule, ink: C.page, label: m.tag, at: Math.round((b.at + 0.35) * 100) / 100, cls: 't' });
    }
  }
  rows.forEach((row, i) => {
    if (row.runs.length) items.push({ k: 'mono', x: textX, y: rowY(i), runs: row.runs, at: row.at, cls: 'r' });
  });
  items.push({ k: 'sans', x: panelX, y: footY, size: 12.5, runs: [{ t: FOOT, c: C.muted }] });
  items.push({ k: 'sans', x: panelX + PANEL_W, y: footY, size: 12.5, anchor: 'end', runs: [{ t: CREDIT, c: C.muted }] });
  return { w: W, h: H, items };
}

// ------------------------------------------------------------------ SVG

const MONO = 'ui-monospace,SFMono-Regular,"Cascadia Mono","DejaVu Sans Mono",Menlo,Consolas,"Liberation Mono",monospace';
const SANS = 'system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif';

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function svg(sc, rows, run, head) {
  const end = Math.max(...sc.items.filter((it) => it.at !== undefined).map((it) => it.at));
  const headline = head.parts.map((p) => p.t).join(' \u00b7 ');
  const title = `CodeByMorning demo: ${headline}`;
  const desc =
    `${headline}. ${DISCLOSURE}. Recording of a real run of "${run.command}" with a scripted assistant. ` +
    'The assistant claims requirement R1 is complete after skipping a test; the integrity check rejects the claim. ' +
    'R2 is claimed complete with failing tests; the engine runs them and rejects it. ' +
    'An out-of-scope edit is reverted, R4 is reported as blocked because a token is missing, and the independent reviewer sends R3 back for a correction. ' +
    `The summary shows ${head.verified} of ${head.total} requirements verified, ${head.blocked} blocked, ` +
    `${head.falseClaims} false "done" claims and ${stat(run, 'New failures')} new failures. ` +
    `Timing is compressed to about ${Math.ceil(end)} seconds. Terminal lines are unedited output. ${CREDIT}.`;
  const attr = (it) => (it.cls ? ` class="${it.cls}" style="animation-delay:${it.at}s"` : '');
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sc.w} ${sc.h}" width="${sc.w}" height="${sc.h}" role="img" aria-labelledby="t d">`);
  out.push(`<title id="t">${esc(title)}</title>`);
  out.push(`<desc id="d">${esc(desc)}</desc>`);
  out.push('<style>');
  out.push(`.m{font-family:${MONO};font-size:${FONT}px;white-space:pre}`);
  out.push(`.s{font-family:${SANS}}`);
  // The still frame is the default: everything is visible unless motion is welcome, so viewers
  // without CSS animation (or with reduced motion) see the complete final frame.
  out.push('@media (prefers-reduced-motion:no-preference){');
  out.push('.r{animation:show .3s ease-out both}');
  out.push('.g{transform-box:fill-box;transform-origin:50% 0;animation:grow .45s cubic-bezier(.2,.8,.2,1) both}');
  out.push('.t{transform-box:fill-box;transform-origin:100% 50%;animation:pop .4s cubic-bezier(.2,1.4,.4,1) both}');
  out.push('@keyframes show{from{opacity:0}to{opacity:1}}');
  out.push('@keyframes grow{from{transform:scaleY(0)}to{transform:none}}');
  out.push('@keyframes pop{from{opacity:0;transform:scale(.6)}to{opacity:1;transform:none}}');
  out.push('}');
  out.push('</style>');
  for (const it of sc.items) {
    if (it.k === 'rect') {
      out.push(`<rect${attr(it)} x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}"${it.r ? ` rx="${it.r}"` : ''} fill="${it.fill}"${it.stroke ? ` stroke="${it.stroke}"` : ''}/>`);
    } else if (it.k === 'dot') {
      out.push(`<circle cx="${it.x}" cy="${it.y}" r="${it.r}" fill="${it.fill}" opacity="${it.o}"/>`);
    } else if (it.k === 'tag') {
      out.push(`<g${attr(it)}><rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="3" fill="${it.fill}"/><text class="s" x="${it.x + it.w / 2}" y="${it.y + it.h - 4.5}" text-anchor="middle" font-size="${TAG.size}" font-weight="700" letter-spacing="0.06em" fill="${it.ink}">${esc(it.label)}</text></g>`);
    } else if (it.k === 'mono') {
      const spans = it.runs.map((r) => `<tspan fill="${r.c}"${r.b ? ' font-weight="700"' : ''}>${esc(r.t)}</tspan>`).join('');
      out.push(`<text class="m ${it.cls}" style="animation-delay:${it.at}s" x="${it.x}" y="${it.y}" xml:space="preserve">${spans}</text>`);
    } else if (it.k === 'sans') {
      const spans = it.runs.map((r) => `<tspan fill="${r.c}"${r.b ? ' font-weight="600"' : ''}>${esc(r.t)}</tspan>`).join('');
      out.push(`<text class="s" x="${it.x}" y="${it.y}" font-size="${it.size}"${it.anchor ? ` text-anchor="${it.anchor}"` : ''} xml:space="preserve">${spans}</text>`);
    }
  }
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

// ------------------------------------------------------------------ PNG (optional)

// Draws the same scene with Pillow. Terminal text goes on a fixed character grid, so a substituted
// glyph cannot shift a line.
const PY = String.raw`
import json, os, sys
from PIL import Image, ImageDraw, ImageFont
spec = json.loads(sys.stdin.buffer.read().decode('utf-8'))
S = spec['scale']
def hexc(h): return tuple(int(h[i:i+2], 16) for i in (1, 3, 5))
cands = []
try:
    import matplotlib
    cands.append(os.path.join(os.path.dirname(matplotlib.__file__), 'mpl-data', 'fonts', 'ttf', 'DejaVuSansMono.ttf'))
except Exception:
    pass
cands += ['/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', '/usr/share/fonts/TTF/DejaVuSansMono.ttf', '/Library/Fonts/DejaVuSansMono.ttf',
          'C:/Windows/Fonts/CascadiaMono.ttf', 'C:/Windows/Fonts/consola.ttf', 'C:/Windows/Fonts/seguisym.ttf']
cands = [p for p in cands if os.path.exists(p)]
if not cands: sys.exit('no monospace font found')
bold = {p: p.replace('DejaVuSansMono.ttf', 'DejaVuSansMono-Bold.ttf') for p in cands}
try:
    from fontTools.ttLib import TTFont
    cmaps = {p: TTFont(p, fontNumber=0).getBestCmap() for p in cands}
except Exception:
    cmaps = None
fonts = {}
def font(path, b):
    key = (path, b)
    if key not in fonts:
        p = bold[path] if b and os.path.exists(bold[path]) else path
        fonts[key] = ImageFont.truetype(p, int(spec['font'] * S))
    return fonts[key]
def pick(ch):
    if cmaps is None: return cands[0]
    for p in cands:
        if ord(ch) in cmaps[p]: return p
    return cands[0]
SANS = [('C:/Windows/Fonts/segoeui.ttf', 'C:/Windows/Fonts/seguisb.ttf'), ('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'),
        ('/System/Library/Fonts/Helvetica.ttc', '/System/Library/Fonts/Helvetica.ttc')]
sans_pair = next(((r, b if os.path.exists(b) else r) for r, b in SANS if os.path.exists(r)), None)
sfonts = {}
def sans(size, b):
    key = (size, b)
    if key not in sfonts:
        sfonts[key] = ImageFont.truetype(sans_pair[1 if b else 0], round(size * S)) if sans_pair else font(cands[0], b)
    return sfonts[key]
img = Image.new('RGB', (round(spec['w'] * S), round(spec['h'] * S)), hexc(spec['page']))
d = ImageDraw.Draw(img)
def box(it): return [it['x'] * S, it['y'] * S, (it['x'] + it['w']) * S - 1, (it['y'] + it['h']) * S - 1]
for it in spec['items']:
    k = it['k']
    if k == 'rect':
        if it.get('r'):
            d.rounded_rectangle(box(it), radius=it['r'] * S, fill=hexc(it['fill']), outline=hexc(it['stroke']) if it.get('stroke') else None, width=S)
        else:
            d.rectangle(box(it), fill=hexc(it['fill']))
    elif k == 'dot':
        rgb = hexc(it['fill']); bg = hexc(spec['panel'])
        mix = tuple(round(bg[i] + (rgb[i] - bg[i]) * it['o']) for i in range(3))
        r = it['r'] * S
        d.ellipse([it['x'] * S - r, it['y'] * S - r, it['x'] * S + r, it['y'] * S + r], fill=mix)
    elif k == 'tag':
        d.rounded_rectangle(box(it), radius=3 * S, fill=hexc(it['fill']))
        f = sans(spec['tagSize'], True)
        d.text(((it['x'] + it['w'] / 2) * S, (it['y'] + it['h'] / 2) * S), it['label'], font=f, fill=hexc(it['ink']), anchor='mm')
    elif k == 'mono':
        col = 0
        for run in it['runs']:
            for ch in run['t']:
                if ch != ' ':
                    d.text((it['x'] * S + col * spec['char'] * S, it['y'] * S), ch, font=font(pick(ch), run.get('b', False)), fill=hexc(run['c']), anchor='ls')
                col += 1
    elif k == 'sans':
        width = sum(sans(it['size'], r.get('b', False)).getlength(r['t']) for r in it['runs'])
        x = it['x'] * S - (width if it.get('anchor') == 'end' else 0)
        for r in it['runs']:
            f = sans(it['size'], r.get('b', False))
            d.text((x, it['y'] * S), r['t'], font=f, fill=hexc(r['c']), anchor='ls')
            x += f.getlength(r['t'])
img.save(spec['out'], optimize=True)
`;

function png(sc, file) {
  const spec = { out: file, scale: 2, w: sc.w, h: sc.h, font: FONT, char: CHAR, tagSize: TAG.size, page: C.page, panel: C.panel, items: sc.items };
  for (const python of process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']) {
    const result = spawnSync(python, ['-I', '-c', PY], { input: JSON.stringify(spec), encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    if (result.error?.code === 'ENOENT') continue;
    if (result.status !== 0) fail(`PNG rendering failed (${python}): ${result.stderr || result.error?.message}`);
    return true;
  }
  fail('PNG rendering needs Python 3 with Pillow on PATH.');
}

// ------------------------------------------------------------------ main

const run = from ? JSON.parse(readFileSync(resolve(from), 'utf8')) : await capture();
if (!from) removeSampleProject(run);
if (saveCapture) {
  const file = resolve(saveCapture);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`, 'utf8');
  writeFileSync(file.replace(/(\.json)?$/, '.txt'), `${run.lines.map((l) => l.text).join('\n')}\n`, 'utf8');
  console.log(`capture  ${file}`);
}
const head = headline(run);
const rows = layout(run);
const sc = scene(rows, head);
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'demo.svg'), svg(sc, rows, run, head), 'utf8');
console.log(`headline ${head.parts.map((p) => p.t).join(' · ')}`);
console.log(`svg      ${join(outDir, 'demo.svg')}  (${rows.length} rows, ends at ${Math.max(...rows.map((r) => r.at))} s)`);
if (wantPng && png(sc, join(outDir, 'demo-final.png'))) console.log(`png      ${join(outDir, 'demo-final.png')}`);
