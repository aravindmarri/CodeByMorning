import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SessionStore } from '../src/core/session.js';
import { renderHtml, sanitizeSvg } from '../src/report/html.js';
import { renderMarkdown } from '../src/report/markdown.js';
import { buildReport } from '../src/report/model.js';
import { tempDir } from './helpers.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SAMPLE = 'examples/sample-report';
const CLI = join(ROOT, 'bin', 'cbm.js');

/** Every local link and image in the sample report, as repository-relative paths, plus in-page anchors. */
function sampleLinks(): { files: Map<string, string>; anchors: string[]; ids: Set<string> } {
  const html = readFileSync(join(ROOT, SAMPLE, 'report.html'), 'utf8');
  const md = readFileSync(join(ROOT, SAMPLE, 'report.md'), 'utf8');
  const files = new Map<string, string>();
  const anchors: string[] = [];
  const add = (from: string, target: string) => {
    if (/^(?:https?:|mailto:|data:)/i.test(target)) return;
    if (target.startsWith('#')) {
      if (from === 'report.html') anchors.push(target.slice(1));
      return;
    }
    const path = decodeURIComponent(target.split('#')[0] ?? '');
    files.set(posix.normalize(posix.join(SAMPLE, path)), from);
  };
  for (const m of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) add('report.html', (m[1] ?? '').replace(/&amp;/g, '&'));
  for (const m of md.matchAll(/\]\(([^)\s]+)\)/g)) add('report.md', m[1] ?? '');
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1] ?? ''));
  return { files, anchors, ids };
}

test('every local link in the sample report resolves to a file that ships with the repository', () => {
  const { files, anchors, ids } = sampleLinks();
  assert.ok(files.size >= 10, `expected the sample to link its evidence logs, found ${files.size} links`);
  for (const [path, from] of files) assert.ok(existsSync(join(ROOT, path)), `${from} links to ${path}, which does not exist`);
  for (const anchor of anchors) assert.ok(ids.has(anchor), `report.html links to #${anchor}, which is not on the page`);

  // A file ignored by .gitignore exists locally but is missing from a fresh clone.
  if (!existsSync(join(ROOT, '.git'))) return;
  const paths = [...files.keys()];
  const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...paths], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  const shipped = new Set(listed.stdout.split('\n').filter(Boolean));
  for (const path of paths) assert.ok(shipped.has(path), `${path} is ignored by git, so the link breaks after a fresh clone`);
});

test('the sample evidence holds no machine-specific paths', () => {
  const dir = join(ROOT, SAMPLE, 'evidence');
  for (const name of readdirSync(dir)) {
    const text = readFileSync(join(dir, name), 'utf8');
    assert.doesNotMatch(text, /[A-Za-z]:\\Users\\|\/home\/|\/Users\/|AppData|\/tmp\/|cbm-sample-/, `${name} contains a local path`);
  }
});

test('reports carry no creator credit by default; the option adds it with an inlined, sanitised logo', async () => {
  const dir = join(tempDir('cbm-attr-'), 'project');
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.CBM_SCRIPT;
  const demo = spawnSync(process.execPath, [CLI, 'demo', '--fast', '--dir', dir], { encoding: 'utf8', env });
  assert.equal(demo.status, 0, demo.stderr);
  const [id] = readdirSync(join(dir, '.codebymorning', 'sessions'));
  assert.ok(id);
  const written = readdirSync(join(dir, '.codebymorning', 'sessions', id, 'report'));
  for (const name of written) {
    const text = readFileSync(join(dir, '.codebymorning', 'sessions', id, 'report', name), 'utf8');
    assert.doesNotMatch(text, /aravind|blogs\.|Built by/i, `${name} written by cbm must not credit anyone`);
  }

  const { session } = new SessionStore(dir, id).load();
  const model = await buildReport(session, join(dir, 'report'));
  // The demo's two rejected claims, each with the check that caught it.
  assert.equal(model.rejectedAttempts.length, 2);
  assert.deepEqual(
    model.rejectedAttempts.map((a) => [a.requirementId, a.outcome, a.caughtBy.length > 0]),
    [
      ['R1', 'integrity_rejected', true],
      ['R2', 'verification_failed', true],
    ],
  );
  const plain = renderHtml(model);
  assert.match(plain, /Claims rejected/);
  assert.doesNotMatch(plain + renderMarkdown(model), /aravind|Built by/i);

  const logo = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><image href="https://example.com/x.png"/><rect width="4" height="4"/></svg>';
  const creator = {
    name: 'Aravind Marri',
    logoSvg: logo,
    links: [
      { label: 'GitHub', href: 'https://github.com/aravindmarri' },
      { label: 'Bad', href: 'javascript:alert(1)' },
    ],
  };
  const html = renderHtml(model, { creator });
  assert.match(html, /Built by Aravind Marri/);
  assert.match(html, /<a href="https:\/\/github\.com\/aravindmarri" rel="noopener">GitHub<\/a>/);
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(html, /(?:src|href)=["']https?:\/\/(?!github\.com\/aravindmarri")/i, 'only the credit links point off the page, and nothing is loaded');
  const uri = html.match(/src="data:image\/svg\+xml;base64,([^"]+)"/);
  assert.ok(uri?.[1], 'the logo is inlined as a data URI');
  const svg = Buffer.from(uri[1], 'base64').toString('utf8');
  assert.equal(svg, sanitizeSvg(logo));
  assert.doesNotMatch(svg, /script|onload|example\.com|<image/i);
  assert.match(svg, /<rect/);
  assert.match(renderMarkdown(model, { creator }), /Built by Aravind Marri · \[GitHub\]\(https:\/\/github\.com\/aravindmarri\)/);
});
