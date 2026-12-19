import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { planPrompt } from '../src/providers/prompts.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

type Decision = { accepted: boolean; outcome: string; reasons: string[]; requirements: string };
const { decideOutcome } = (await import(pathToFileURL(join(ROOT, 'examples', 'live-trial', 'outcome.mjs')).href)) as {
  decideOutcome: (summary: unknown) => Decision;
};

/** The shape of the real trial recorded on 2026-12-18, reduced to what decides the outcome. */
function goodRun() {
  return {
    session: {
      exitCode: 0,
      killedAfterTimeout: false,
      status: 'completed',
      ledger: { total: 3, verified: 0, partiallyVerified: 3 },
    },
    result: { projectTests: { passed: true }, acceptance: { passed: true, tests: 5, pass: 5, fail: 0 } },
    originalUntouched: { fixtureSourceUnchanged: true, trialCheckoutHeadUnchanged: true, trialCheckoutStillOnMain: true, trialCheckoutClean: true },
  };
}

test('live trial: a clean run is accepted, and requirement verification is reported separately', () => {
  const decision = decideOutcome(goodRun());
  assert.equal(decision.accepted, true);
  assert.equal(decision.outcome, 'accepted');
  assert.equal(decision.requirements, '0 of 3 requirements verified by CodeByMorning, 3 partially verified');
});

test('live trial: failing project tests, a failed or timed-out session, or a changed checkout is never accepted', () => {
  const cases: [string, (s: ReturnType<typeof goodRun>) => void, RegExp][] = [
    [
      'project tests fail',
      (s) => {
        s.result.projectTests.passed = false;
      },
      /project's own tests/,
    ],
    [
      'project tests not run',
      (s) => {
        (s.result as Record<string, unknown>).projectTests = undefined;
      },
      /project's own tests/,
    ],
    [
      'acceptance fails',
      (s) => {
        s.result.acceptance.passed = false;
      },
      /acceptance test/,
    ],
    [
      'session exit code',
      (s) => {
        s.session.exitCode = 1;
      },
      /exited with 1/,
    ],
    [
      'session timed out',
      (s) => {
        s.session.killedAfterTimeout = true;
        (s.session as Record<string, unknown>).exitCode = null;
      },
      /time limit/,
    ],
    [
      'session failed',
      (s) => {
        s.session.status = 'failed';
      },
      /"failed"/,
    ],
    [
      'session paused',
      (s) => {
        s.session.status = 'paused';
      },
      /"paused"/,
    ],
    [
      'status unreadable',
      (s) => {
        (s.session as Record<string, unknown>).status = undefined;
      },
      /"unknown"/,
    ],
    [
      'checkout changed',
      (s) => {
        s.originalUntouched.trialCheckoutClean = false;
      },
      /original checkout/,
    ],
    [
      'checkout not checked',
      (s) => {
        (s as Record<string, unknown>).originalUntouched = {};
      },
      /original checkout/,
    ],
  ];
  for (const [name, mutate, reason] of cases) {
    const summary = goodRun();
    mutate(summary);
    const decision = decideOutcome(summary);
    assert.equal(decision.accepted, false, name);
    assert.match(decision.outcome, /^not accepted: /, name);
    assert.match(decision.outcome, reason, name);
  }
});

test('plan prompt: human steps are kept for what a person must judge, not for what the engine checks', () => {
  const prompt = planPrompt({
    request: 'Fix CSV escaping',
    stack: ['node'],
    checkCommands: ['npm test'],
    allowedCommands: ['node --test', 'npm test'],
    instructionFiles: [],
  });
  assert.match(prompt, /can never be checked by the engine/);
  assert.match(prompt, /unchanged function signature or export/);
  assert.match(prompt, /deleted, skipped or emptied tests/);
  assert.match(prompt, /visual design/);
});

test('published live-trial evidence carries no personal paths, addresses or account details', () => {
  const dir = join(ROOT, 'evaluations', 'live-trials');
  const files: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const path = join(d, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk(dir);
  assert.ok(files.length > 5, 'the trial evidence is checked in');
  // `pkg@1.0.0` in npm output is not an email address; the pattern needs a real top-level domain.
  const forbidden = [
    /[A-Za-z]:[\\/]+Users[\\/]/i,
    /\/home\/[a-z]/,
    /\/Users\/[a-z]/,
    /AppData/i,
    /[\w.+-]+@[a-z][\w-]*\.[a-z]{2,}\b/i,
    /session_id|credential|total_cost_usd|costUSD|api_key|token=|Bearer /i,
  ];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const pattern of forbidden) assert.doesNotMatch(text, pattern, `${file} matches ${pattern}`);
  }
});
