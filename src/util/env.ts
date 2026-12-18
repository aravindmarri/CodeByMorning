const SECRET_NAME =
  /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY)(?:_|$)|^(?:ANTHROPIC|OPENAI|AWS|AZURE|GCP|GOOGLE|GH|GITHUB|NPM|DOCKER|SLACK|STRIPE)_.*(?:KEY|TOKEN|SECRET|AUTH)/i;

/** True when a variable name looks like it holds a credential. */
export function looksSecret(name: string): boolean {
  return SECRET_NAME.test(name);
}

/**
 * The environment handed to checks and agents that run unattended: the
 * developer's environment without anything that looks like a credential.
 * Names listed in `keep` are passed through. Values are never logged.
 */
export function scrubEnv(source: NodeJS.ProcessEnv, keep: readonly string[] = []): NodeJS.ProcessEnv {
  const kept = new Set(keep.map((k) => k.toUpperCase()));
  const result: NodeJS.ProcessEnv = {};
  for (const name of Object.keys(source)) {
    const value = source[name];
    if (value === undefined) continue;
    if (looksSecret(name) && !kept.has(name.toUpperCase())) continue;
    result[name] = value;
  }
  return result;
}
