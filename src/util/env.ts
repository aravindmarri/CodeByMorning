/** Names whose value is itself a credential: tokens, keys, passwords, connection strings and signed URLs. */
const SECRET_VALUE_NAME = new RegExp(
  [
    '(?:^|_)(?:TOKEN|SECRET|SECRETS|PASSWORD|PASSWD|PASSPHRASE|PWD|PAT|CREDENTIALS?|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH|DSN)(?:_|$)',
    '(?:PASSWORD|PASSWD|PASSPHRASE|APIKEY|SECRET|TOKEN)$',
    '^(?:ANTHROPIC|OPENAI|AWS|AZURE|GCP|GOOGLE|GH|GITHUB|GITLAB|NPM|DOCKER|SLACK|STRIPE)_.*(?:KEY|TOKEN|SECRET|AUTH|PAT)',
    '(?:^|_)(?:DATABASE|DB|REDIS|MONGO|MONGODB|POSTGRES|POSTGRESQL|MYSQL|AMQP|RABBITMQ)_?(?:URL|URI)(?:_|$)',
    '(?:^|_)CONNECTION_?STRINGS?(?:_|$)',
    'WEBHOOK',
  ].join('|'),
  'i',
);

/** Names that hold no secret themselves but hand a process the means to act as the developer. */
const ACCESS_NAME =
  /^(?:SSH_AUTH_SOCK|SSH_AGENT_PID|KUBECONFIG|GOOGLE_APPLICATION_CREDENTIALS|AWS_SHARED_CREDENTIALS_FILE|AWS_CONFIG_FILE|DOCKER_CONFIG|NPM_CONFIG_USERCONFIG|GIT_ASKPASS|SSH_ASKPASS)$/i;

/** The working directory variable ends in PWD and is not a password. */
const NOT_SECRET = /^(?:PWD|OLDPWD)$/i;

/** True when a variable's value should be treated as a credential wherever it shows up. */
export function holdsSecretValue(name: string): boolean {
  return !NOT_SECRET.test(name) && !ACCESS_NAME.test(name) && SECRET_VALUE_NAME.test(name);
}

/** True when a variable name looks like it holds a credential or grants access to one. */
export function looksSecret(name: string): boolean {
  return holdsSecretValue(name) || ACCESS_NAME.test(name);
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

/**
 * Values of credential-named variables, longest first, so text can be searched
 * for them literally. Short values are left out: they would match ordinary words.
 */
export function secretValues(source: NodeJS.ProcessEnv, minLength = 8): string[] {
  const values = new Set<string>();
  for (const name of Object.keys(source)) {
    const value = source[name];
    if (value === undefined || value.length < minLength || !holdsSecretValue(name)) continue;
    values.add(value);
  }
  return [...values].sort((a, b) => b.length - a.length);
}
