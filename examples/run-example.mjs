#!/usr/bin/env node
// Run one of the examples end to end with a simulated agent.
//
//   node examples/run-example.mjs dotnet-inventory
//   node examples/run-example.mjs dotnet-inventory --expect-verified   (exit 1 unless all verified)
//
// The example project is copied to a temporary folder and committed there, then a
// CodeByMorning session runs against it. The agent's edits come from the example's
// script folder (no AI model is involved, and the report says so). The worktree,
// the builds, the test runs, the integrity checks and the report are real.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const name = process.argv[2];
const available = readdirSync(here, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(here, entry.name, 'script', 'script.json')))
  .map((entry) => entry.name);

if (!name || !available.includes(name)) {
  console.error(`Usage: node examples/run-example.mjs <${available.join('|')}>`);
  process.exit(1);
}

const cli = join(here, '..', 'bin', 'cbm.js');
const scriptFile = join(here, name, 'script', 'script.json');
const { request } = JSON.parse(readFileSync(scriptFile, 'utf8'));
const project = mkdtempSync(join(tmpdir(), 'cbm-ex-'));
cpSync(join(here, name, 'project'), project, { recursive: true });

function must(command, args) {
  const result = spawnSync(command, args, { cwd: project, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

must('git', ['init', '-q', '-b', 'main']);
must('git', ['config', 'user.name', 'Example Developer']);
must('git', ['config', 'user.email', 'example@example.invalid']);
must('git', ['config', 'core.autocrlf', 'false']);
must('git', ['add', '-A']);
must('git', ['commit', '-q', '-m', `${name} example project`]);

console.log(`\n  Example project: ${project}`);
const extra = process.argv.slice(3);
const expectVerified = extra.includes('--expect-verified');
const session = spawnSync(process.execPath, [cli, 'start', request, '--script', scriptFile, ...extra.filter((arg) => arg !== '--expect-verified')], { cwd: project, stdio: 'inherit' });
console.log(`  Look around afterwards:  cd "${project}"  then  node "${cli}" review`);
if (session.status !== 0) process.exit(session.status ?? 1);

// With --expect-verified (used in CI) the run fails unless every requirement ended verified.
if (expectVerified) {
  const status = JSON.parse(spawnSync(process.execPath, [cli, 'status', '--json'], { cwd: project, encoding: 'utf8' }).stdout);
  const unverified = status.requirements.filter((r) => r.status !== 'verified');
  if (unverified.length > 0) {
    console.error(`  Expected every requirement to be verified, but: ${unverified.map((r) => `${r.id} is ${r.status}`).join(', ')}`);
    process.exit(1);
  }
}
