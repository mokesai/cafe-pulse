/**
 * MOK-242 — test account passwords must come from the environment.
 *
 * The repo is public, so a password written in a test, fixture or script is a
 * published password. This scans the E2E code for the patterns that leaked
 * passwords before: a literal after a password env read (`?? '...'`), a
 * `password: '...'` property, and `.fill('...')` into a password field.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import { credentialsFromEnv, hasCredentials } from '../e2e/fixtures/credentials'

const ROOT = join(__dirname, '..')
const SCANNED_DIRS = ['e2e', 'tests/e2e']
const SCANNED_FILES = ['scripts/seed-cogs-dataset.ts']

function listFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...listFiles(path))
    else if (/\.(ts|tsx|js|mjs)$/.test(name)) out.push(path)
  }
  return out
}

const LEAK_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'fallback after a password variable', re: /PASSWORD\s*(\?\?|\|\|)\s*['"`][^'"`]+['"`]/ },
  { name: 'password property with a literal', re: /\bpassword\s*:\s*['"`][^'"`]+['"`]/i },
  { name: 'literal typed into a password field', re: /password[^\n]*\.fill\(\s*['"`][^'"`]+['"`]\s*\)/i },
  { name: 'hard-coded password constant', re: /\b[A-Z_]*PASSWORD\s*=\s*['"`][^'"`]+['"`]/ },
]

describe('no hard-coded test passwords (MOK-242)', () => {
  const files = [
    ...SCANNED_DIRS.flatMap(d => listFiles(join(ROOT, d))),
    ...SCANNED_FILES.map(f => join(ROOT, f)),
  ]

  it('scans some files', () => {
    expect(files.length).toBeGreaterThan(5)
  })

  it('finds no password literal in E2E code or the demo seed script', () => {
    const hits: string[] = []
    for (const file of files) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        for (const { name, re } of LEAK_PATTERNS) {
          // Report location and rule only: never echo the line itself.
          if (re.test(line)) hits.push(`${relative(ROOT, file)}:${i + 1} (${name})`)
        }
      })
    }
    expect(hits).toEqual([])
  })
})

describe('credentialsFromEnv', () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
  })

  it('returns the first prefix that has both variables', () => {
    delete process.env.T_A_EMAIL
    process.env.T_B_EMAIL = 'b@example.test'
    process.env.T_B_PASSWORD = 'pw-b'
    expect(credentialsFromEnv('T_A', 'T_B')).toEqual({ email: 'b@example.test', password: 'pw-b' })
    expect(hasCredentials('T_A', 'T_B')).toBe(true)
  })

  it('skips a prefix with only one of the two variables', () => {
    process.env.T_C_EMAIL = 'c@example.test'
    delete process.env.T_C_PASSWORD
    expect(hasCredentials('T_C')).toBe(false)
    expect(() => credentialsFromEnv('T_C')).toThrow(/T_C_EMAIL \/ T_C_PASSWORD/)
  })

  it('names every variable it tried when none is set', () => {
    expect(() => credentialsFromEnv('T_X', 'T_Y')).toThrow(
      'Missing test credentials: set T_X_EMAIL / T_X_PASSWORD or T_Y_EMAIL / T_Y_PASSWORD.'
    )
  })
})
