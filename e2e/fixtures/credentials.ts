/**
 * Test account credentials come only from environment variables (MOK-242).
 *
 * Never add a fallback email or password here or in a spec: this repo is
 * public, and a password written in it is a published password. Locally,
 * export the variables (values are in the team password manager); in CI they
 * come from the `preview` environment's GitHub secrets.
 */

export interface Credentials {
  email: string
  password: string
}

/**
 * Read an email/password pair from `<prefix>_EMAIL` and `<prefix>_PASSWORD`,
 * trying each prefix in order. Throws a message naming the variables when
 * none is set. Call it inside a test or hook, not at module load, so that
 * listing tests still works without credentials.
 */
export function credentialsFromEnv(...prefixes: string[]): Credentials {
  for (const prefix of prefixes) {
    const email = process.env[`${prefix}_EMAIL`]
    const password = process.env[`${prefix}_PASSWORD`]
    if (email && password) return { email, password }
  }
  const names = prefixes.map(p => `${p}_EMAIL / ${p}_PASSWORD`).join(' or ')
  throw new Error(`Missing test credentials: set ${names}.`)
}

/** True when any of the prefixes has both variables set. */
export function hasCredentials(...prefixes: string[]): boolean {
  return prefixes.some(p => Boolean(process.env[`${p}_EMAIL`] && process.env[`${p}_PASSWORD`]))
}
