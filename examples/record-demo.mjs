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
// animation's timing is the real run's order and spacing compressed to about 25 seconds.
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
// `mark` highlights the row: 'bad' for the rejected claim, 'note' for the verdict.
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
  { re: /^ {2}\d\d:\d\d:\d\d ! R4 blocked:/ },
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

// ------------------------------------------------------------------ layout

const COLS = 100;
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
  markNote: '#33291a',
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

/** Wrap a line at spaces to fit COLS, continuing under the message text. Joining the rows with one space gives the line back. */
function wrap(text) {
  if (text.length <= COLS) return [text];
  const indent = /^ {2}\d\d:\d\d:\d\d [•✓✗!] /.test(text) ? 13 : 2;
  const rows = [];
  let rest = text;
  let first = true;
  while (rest.length > (first ? COLS : COLS - indent)) {
    const width = first ? COLS : COLS - indent;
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

function layout(run) {
  const picked = select(run);
  const firstEvent = picked.find((p) => /^ {2}\d\d:\d\d:\d\d /.test(p.text ?? ''));
  const lastEvent = [...picked].reverse().find((p) => /^ {2}\d\d:\d\d:\d\d /.test(p.text ?? ''));
  const span = Math.max(1, lastEvent.ms - firstEvent.ms);
  // Prompt at 0.4 s, banner at 1 s, events spread over 2.5-20 s in their real proportions,
  // then the summary appears line by line from 21.5 s. The last frame holds.
  const rows = [{ runs: [{ t: '$ ', c: C.sun, b: true }, { t: run.command, c: C.ink, b: true }], at: 0.4, source: null }];
  let summaryAt = null;
  let banner = 0;
  for (const p of picked) {
    let at;
    if (p.summary) summaryAt = 21.5;
    if (p.ms === null) at = summaryAt ?? 1;
    else if (summaryAt !== null) at = summaryAt += 0.35;
    else if (/^ {2}\d\d:\d\d:\d\d /.test(p.text)) at = 2.5 + ((p.ms - firstEvent.ms) / span) * 17.5;
    else at = 1 + 0.15 * banner++;
    if (p.text === '') {
      rows.push({ runs: [], at, source: '' });
      continue;
    }
    const wrapped = wrap(p.text);
    const indent = /^ {2}\d\d:\d\d:\d\d [•✓✗!] /.test(p.text) ? 13 : 2;
    const parts = splitRuns(colour(p.text, p.style), wrapped, indent);
    parts.forEach((runs, i) => rows.push({ runs, at: Math.round(at * 100) / 100, mark: p.mark, source: i === 0 ? p.text : null, cont: i > 0 }));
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

// ------------------------------------------------------------------ SVG

const FONT = 13;
const LINE = 18;
const CHAR = 7.85; // generous monospace advance at 13 px, so the frame fits the widest common fonts
const PAD = 22;
const BAR = 34;
const W = Math.round(COLS * CHAR + PAD * 2 + 40);

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function geometry(rows) {
  const panelX = 20;
  const panelY = 20;
  const panelW = W - 40;
  const panelH = BAR + PAD + rows.length * LINE + PAD - 4;
  const H = panelY + panelH + 52;
  return { panelX, panelY, panelW, panelH, H, textX: panelX + PAD, firstY: panelY + BAR + PAD + 8, captionY: panelY + panelH + 32 };
}

const CAPTION = 'Scripted assistant. Real checks, real git.';

/** A highlight band starts on the first row of a run of rows with the same mark and covers the whole run. */
function bandRows(rows, i) {
  const mark = rows[i].mark;
  if (!mark || (i > 0 && rows[i - 1].mark === mark)) return 0;
  let n = 1;
  while (rows[i + n]?.mark === mark) n++;
  return n;
}

/** A number from one of the captured summary lines, such as "  Verified                  3". */
function stat(run, label) {
  const line = run.lines.find((l) => new RegExp(`^ {2}${label} +\\d+$`).test(l.text));
  if (!line) fail(`the demo output has no "${label}" line`);
  return Number(line.text.trim().split(/ +/).pop());
}

function svg(rows, run) {
  const g = geometry(rows);
  const end = Math.max(...rows.map((r) => r.at));
  const title = 'CodeByMorning demo: a coding agent\u2019s false "complete" claims are rejected by real checks';
  const desc =
    `Recording of a real run of "${run.command}" with a scripted assistant. ` +
    'The assistant claims requirement R1 is complete after skipping a test; the integrity check rejects the claim. ' +
    'R2 is claimed complete with failing tests; the engine runs them and rejects it. ' +
    'An out-of-scope edit is reverted, R4 is reported as blocked because a token is missing, and the independent reviewer sends R3 back for a correction. ' +
    `The summary shows ${stat(run, 'Verified')} of ${stat(run, 'Requirements')} requirements verified, ${stat(run, 'Blocked')} blocked, ` +
    `${stat(run, 'False "done" claims')} false "done" claims and ${stat(run, 'New failures')} new failures. ` +
    `Timing is compressed to about ${Math.ceil(end)} seconds. Text lines are unedited output.`;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${g.H}" width="${W}" height="${g.H}" role="img" aria-labelledby="t d">`);
  out.push(`<title id="t">${esc(title)}</title>`);
  out.push(`<desc id="d">${esc(desc)}</desc>`);
  out.push('<style>');
  out.push(`text{font-family:ui-monospace,SFMono-Regular,"Cascadia Mono","DejaVu Sans Mono",Menlo,Consolas,"Liberation Mono",monospace;font-size:${FONT}px;white-space:pre}`);
  out.push('.c{font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;font-size:14px}');
  out.push('.r{opacity:0;animation:show .3s ease-out both}');
  out.push('@keyframes show{from{opacity:0}to{opacity:1}}');
  out.push('@media (prefers-reduced-motion:reduce){.r{opacity:1;animation:none}}');
  out.push('</style>');
  out.push(`<rect width="${W}" height="${g.H}" fill="${C.page}"/>`);
  out.push(`<rect x="${g.panelX + 0.5}" y="${g.panelY + 0.5}" width="${g.panelW - 1}" height="${g.panelH - 1}" rx="10" fill="${C.panel}" stroke="${C.border}"/>`);
  out.push(`<path d="M${g.panelX + 1} ${g.panelY + BAR}h${g.panelW - 2}" stroke="${C.border}"/>`);
  for (const [i, colour] of [C.bad, C.warn, C.ok].entries()) out.push(`<circle cx="${g.panelX + 20 + i * 18}" cy="${g.panelY + BAR / 2}" r="5.5" fill="${colour}" opacity="0.55"/>`);
  rows.forEach((row, i) => {
    const y = g.firstY + i * LINE;
    const delay = `style="animation-delay:${row.at}s"`;
    const parts = [];
    const band = bandRows(rows, i);
    if (band) parts.push(`<rect x="${g.panelX + 8}" y="${y - LINE + 5}" width="${g.panelW - 16}" height="${band * LINE}" rx="3" fill="${row.mark === 'bad' ? C.markBad : C.markNote}"/>`);
    if (row.runs.length) {
      const spans = row.runs.map((r) => `<tspan fill="${r.c}"${r.b ? ' font-weight="700"' : ''}>${esc(r.t)}</tspan>`).join('');
      parts.push(`<text x="${g.textX}" y="${y}" xml:space="preserve">${spans}</text>`);
    }
    if (parts.length) out.push(`<g class="r" ${delay}>${parts.join('')}</g>`);
  });
  out.push(`<text class="c" x="${W / 2}" y="${g.captionY}" text-anchor="middle" fill="${C.muted}">${esc(CAPTION)}</text>`);
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

// ------------------------------------------------------------------ PNG (optional)

// Draws the final frame on a fixed character grid with Pillow, so a substituted glyph cannot shift a line.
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
bold = {p: p.replace('DejaVuSansMono.ttf', 'DejaVuSansMono-Bold.ttf') for p in cands}
try:
    from fontTools.ttLib import TTFont
    cmaps = {p: TTFont(p, fontNumber=0).getBestCmap() for p in cands}
except Exception:
    cmaps = None
if not cands: sys.exit('no monospace font found')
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
ui = None
for p in ['C:/Windows/Fonts/segoeui.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/System/Library/Fonts/Helvetica.ttc']:
    if os.path.exists(p): ui = ImageFont.truetype(p, int(14 * S)); break
if ui is None: ui = font(cands[0], False)
img = Image.new('RGB', (spec['w'] * S, spec['h'] * S), hexc(spec['page']))
d = ImageDraw.Draw(img)
px, py, pw, ph = [v * S for v in spec['panel']]
d.rounded_rectangle([px, py, px + pw - 1, py + ph - 1], radius=10 * S, fill=hexc(spec['panelFill']), outline=hexc(spec['border']), width=S)
d.line([px + S, py + spec['bar'] * S, px + pw - 2 * S, py + spec['bar'] * S], fill=hexc(spec['border']), width=S)
for i, c in enumerate(spec['dots']):
    cx, cy, r = px + (20 + i * 18) * S, py + spec['bar'] * S / 2, 5.5 * S
    rgb = hexc(c); bg = hexc(spec['panelFill'])
    mix = tuple(round(bg[k] + (rgb[k] - bg[k]) * 0.55) for k in range(3))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=mix)
cw = spec['char'] * S
for row in spec['rows']:
    y = row['y'] * S
    if row['band']:
        top = y - (spec['line'] - 5) * S
        d.rounded_rectangle([px + 8 * S, top, px + pw - 8 * S, top + row['band'] * spec['line'] * S], radius=3 * S, fill=hexc(row['mark']))
    col = 0
    for run in row['runs']:
        for ch in run['t']:
            if ch != ' ':
                d.text((spec['textX'] * S + col * cw, y), ch, font=font(pick(ch), run.get('b', False)), fill=hexc(run['c']), anchor='ls')
            col += 1
d.text((spec['w'] * S / 2, spec['captionY'] * S), spec['caption'], font=ui, fill=hexc(spec['muted']), anchor='ms')
img.save(spec['out'], optimize=True)
`;

function png(rows, file) {
  const g = geometry(rows);
  const spec = {
    out: file,
    scale: 2,
    w: W,
    h: g.H,
    font: FONT,
    line: LINE,
    char: CHAR,
    bar: BAR,
    page: C.page,
    panelFill: C.panel,
    border: C.border,
    muted: C.muted,
    dots: [C.bad, C.warn, C.ok],
    panel: [g.panelX, g.panelY, g.panelW, g.panelH],
    textX: g.textX,
    captionY: g.captionY,
    caption: CAPTION,
    rows: rows.map((row, i) => ({ y: g.firstY + i * LINE, band: bandRows(rows, i), mark: row.mark === 'bad' ? C.markBad : C.markNote, runs: row.runs })),
  };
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
const rows = layout(run);
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'demo.svg'), svg(rows, run), 'utf8');
console.log(`svg      ${join(outDir, 'demo.svg')}  (${rows.length} rows, ends at ${Math.max(...rows.map((r) => r.at))} s)`);
if (wantPng && png(rows, join(outDir, 'demo-final.png'))) console.log(`png      ${join(outDir, 'demo-final.png')}`);
