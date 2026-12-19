// Decides the live trial's outcome from its summary. Kept apart from run.mjs so the rules are tested.
//
// "accepted" is a statement about the trial, not about the requirements: the session finished on its
// own, the project's tests and the hidden acceptance test pass on the session branch, and the original
// checkout was left alone. How many requirements CodeByMorning itself verified is reported next to it
// and is never folded into it.

/**
 * @param {object} summary the trial summary as run.mjs builds it
 * @returns {{ accepted: boolean, outcome: string, reasons: string[], requirements: string }}
 */
export function decideOutcome(summary) {
  const reasons = [];
  const session = summary.session ?? {};
  if (session.killedAfterTimeout) reasons.push('the session was stopped after the time limit');
  if (session.exitCode !== 0) reasons.push(`cbm start exited with ${session.exitCode ?? 'no code'}`);
  if (session.status !== 'completed') reasons.push(`the session ended as "${session.status ?? 'unknown'}", not "completed"`);

  const result = summary.result ?? {};
  if (result.projectTests?.passed !== true) reasons.push("the project's own tests did not pass on the session branch");
  if (result.acceptance?.passed !== true) reasons.push('the acceptance test did not pass on the session branch');

  const untouched = summary.originalUntouched ?? {};
  if (Object.keys(untouched).length === 0 || !Object.values(untouched).every(Boolean)) reasons.push('the original checkout changed');

  const ledger = session.ledger ?? {};
  const requirements =
    ledger.total > 0
      ? `${ledger.verified ?? 0} of ${ledger.total} requirements verified by CodeByMorning, ${ledger.partiallyVerified ?? 0} partially verified`
      : 'no requirement results recorded';
  const accepted = reasons.length === 0;
  return { accepted, outcome: accepted ? 'accepted' : `not accepted: ${reasons.join('; ')}`, reasons, requirements };
}
