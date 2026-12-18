import { join } from 'node:path';
import type { SessionStore } from '../core/session.js';
import type { Session } from '../core/types.js';
import { atomicWrite, ensureDir } from '../util/fs.js';
import { renderHtml } from './html.js';
import { renderMarkdown, renderPullRequest } from './markdown.js';
import { type ReportModel, buildReport } from './model.js';

export interface ReportFiles {
  model: ReportModel;
  markdown: string;
  html: string;
  json: string;
  pullRequest: string;
}

/** Build the report from recorded state and write all four files into the session's report directory. */
export async function writeReports(store: SessionStore, session: Session): Promise<ReportFiles> {
  ensureDir(store.reportDir);
  const model = await buildReport(session, store.reportDir);
  const files = {
    markdown: join(store.reportDir, 'report.md'),
    html: join(store.reportDir, 'report.html'),
    json: join(store.reportDir, 'report.json'),
    pullRequest: join(store.reportDir, 'pull-request.md'),
  };
  atomicWrite(files.markdown, renderMarkdown(model));
  atomicWrite(files.html, renderHtml(model));
  atomicWrite(files.json, `${JSON.stringify(model, null, 2)}\n`);
  atomicWrite(files.pullRequest, renderPullRequest(model));
  return { model, ...files };
}
