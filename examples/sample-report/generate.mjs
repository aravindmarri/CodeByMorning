#!/usr/bin/env node
// Regenerates the sample morning report in this folder from the bundled demo.
//
//   npm run build
//   node examples/sample-report/generate.mjs
//
// The demo runs a scripted (simulated) agent on the ledger-lite sample project in a new
// temporary folder. The worktree, test runs, integrity checks, commits and report are real.
// This script then rebuilds the report with stable values for the parts that would otherwise
// differ on every run or every machine, and only those (see README.md in this folder):
//   - timestamps are shifted so the session starts at 2026-01-01 06:30 UTC (durations are kept)
//   - the session id becomes 20260101-063000-demo, and the branch name ends in -demo
//   - the temporary project folder becomes <sample-project> in the evidence logs
//   - evidence links point at ./evidence/ instead of ../evidence/
// It also turns on the creator credit in the footer (off in every report `cbm` writes), with the
// logo read from assets/branding/ and inlined, so the page still makes no network requests.

process.env.TZ = 'UTC';

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SAMPLE_ID = '20260101-063000-demo';
const SAMPLE_START = Date.parse('2026-01-01T06:30:00.000Z');
const PLACEHOLDER = '<sample-project>';

const dist = (file) => pathToFileURL(join(ROOT, 'dist', file)).href;
if (!existsSync(join(ROOT, 'dist', 'cli', 'main.js'))) {
  console.error('Build first: npm run build');
  process.exit(1);
}
const { buildReport } = await import(dist('report/model.js'));
const { renderHtml } = await import(dist('report/html.js'));
const { renderMarkdown } = await import(dist('report/markdown.js'));
const { buildShareReport } = await import(dist('report/share.js'));
const { SessionStore } = await import(dist('core/session.js'));

const CREATOR = {
  name: 'Aravind Marri',
  logoSvg: readFileSync(join(ROOT, 'assets', 'branding', 'aravind-marri-logo.svg'), 'utf8'),
  links: [
    { label: 'GitHub', href: 'https://github.com/aravindmarri' },
    { label: 'Technical Blog', href: 'https://blogs.aravindmarri.com' },
    { label: 'CodeByMorning', href: 'https://github.com/aravindmarri/CodeByMorning' },
  ],
};

const work = mkdtempSync(join(tmpdir(), 'cbm-sample-'));
const project = join(work, 'ledger-lite');
try {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.CBM_SCRIPT;
  const demo = spawnSync(process.execPath, [join(ROOT, 'bin', 'cbm.js'), 'demo', '--fast', '--dir', project], { encoding: 'utf8', env });
  if (demo.status !== 0) throw new Error(`cbm demo failed:\n${demo.stdout}\n${demo.stderr}`);

  const sessionsDir = join(project, '.codebymorning', 'sessions');
  const [sessionId, ...others] = readdirSync(sessionsDir);
  if (!sessionId || others.length > 0) throw new Error(`expected one demo session in ${sessionsDir}`);
  const sessionDir = join(sessionsDir, sessionId);
  const { session } = new SessionStore(project, sessionId).load();

  // Shift every timestamp by the same amount, so durations and their order stay as recorded.
  const delta = SAMPLE_START - Date.parse(session.segments[0].start);
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  const shift = (value) => {
    if (typeof value === 'string') return iso.test(value) ? new Date(Date.parse(value) + delta).toISOString() : value;
    if (Array.isArray(value)) return value.map(shift);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shift(v)]));
    return value;
  };

  const model = await buildReport(shift(session), join(sessionDir, 'report'));
  model.generatedAt = model.finishedAt ?? model.generatedAt;

  // Text that names this machine: the temporary folder (in every spelling a log may use) and the session id.
  const projectForms = [project, project.replace(/\\/g, '/'), pathToFileURL(project).href.replace(/^file:\/\/\//, '')];
  // The session branch ends in the last four characters of the session id.
  const branch = session.workspace?.branch ?? '';
  const sampleBranch = branch.replace(/-[^-]+$/, '-demo');
  const scrub = (text) => {
    let out = text;
    for (const form of projectForms) out = out.split(form).join(PLACEHOLDER);
    if (branch) out = out.split(branch).join(sampleBranch);
    return out.split(sessionId).join(SAMPLE_ID);
  };
  const scrubAll = (value) => {
    if (typeof value === 'string') return scrub(value);
    if (Array.isArray(value)) return value.map(scrubAll);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubAll(v)]));
    return value;
  };
  const sample = scrubAll(model);

  const html = renderHtml(sample, { creator: CREATOR }).replace(/href="\.\.\/evidence\//g, 'href="evidence/');
  const markdown = renderMarkdown(sample, { creator: CREATOR }).replace(/\]\(\.\.\/evidence\//g, '](evidence/');
  const share = `${JSON.stringify(buildShareReport(sample), null, 2)}\n`;

  for (const name of ['report.html', 'report.md', 'report.share.json', 'evidence']) rmSync(join(HERE, name), { recursive: true, force: true });
  writeFileSync(join(HERE, 'report.html'), html);
  writeFileSync(join(HERE, 'report.md'), markdown);
  writeFileSync(join(HERE, 'report.share.json'), share);

  // Only the logs the report links to, from the synthetic demo project.
  const linked = new Set([...html.matchAll(/href="evidence\/([^"]+)"/g), ...markdown.matchAll(/\]\(evidence\/([^)]+)\)/g)].map((m) => m[1]));
  mkdirSync(join(HERE, 'evidence'), { recursive: true });
  for (const name of [...linked].sort()) {
    if (!/^[\w.-]+\.log$/.test(name)) throw new Error(`unexpected evidence link: ${name}`);
    writeFileSync(join(HERE, 'evidence', name), scrub(readFileSync(join(sessionDir, 'evidence', name), 'utf8')));
  }

  // Nothing that identifies this machine may be left in the sample.
  const markers = [work, work.replace(/\\/g, '/'), tmpdir(), tmpdir().replace(/\\/g, '/'), hostname(), sessionId];
  const user = userInfo().username;
  if (user.length >= 4) markers.push(user);
  const files = ['report.html', 'report.md', 'report.share.json', ...[...linked].map((n) => join('evidence', n))];
  for (const file of files) {
    // The creator credit is intended public text; it is left out before looking for machine-specific values.
    let text = readFileSync(join(HERE, file), 'utf8').replace(/data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+/g, '');
    for (const value of [CREATOR.name, ...CREATOR.links.map((l) => l.href)]) text = text.split(value).join('');
    text = text.toLowerCase();
    for (const marker of markers) {
      if (marker && text.includes(marker.toLowerCase())) throw new Error(`${file} still contains a machine-specific value`);
    }
  }

  const ledger = sample.ledger;
  console.log(`Sample report written to examples/sample-report (${files.length} files).`);
  console.log(`  ${ledger.verified}/${ledger.total} verified, ${ledger.blocked} blocked, ${sample.rejectedClaims} false "done" claims caught.`);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
