/**
 * Shared setup for the simulation and sim-recipe dev scripts: env loading, a service client that
 * refuses to run against the production Supabase project, the tenant to simulate, and the date
 * range (by default the 90 days up to yesterday, so "sold in the last 90 days" figures are real).
 *
 * Every script takes:
 *   --tenant <slug | uuid>   (also --tenant-id; default bigcafe)
 *   --start-date YYYY-MM-DD  --end-date YYYY-MM-DD
 *   --env <path>             (default .env.local)
 */
import dotenv from 'dotenv'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

export const BIGCAFE_TENANT_ID = '4fa1cbbe-49ff-4cde-a686-8d34252945b4'
const PROD_PROJECT_REF = 'tjxarjzohmwqiqdruczv'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const DEFAULT_SIM_DAYS = 90

export function argValue(args: string[], name: string, fallback: string): string {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

export function devServiceClient(args: string[]): SupabaseClient {
  dotenv.config({ path: argValue(args, '--env', '.env.local') })
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('Missing SUPABASE_URL / NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY')
    process.exit(1)
  }
  if (url.includes(PROD_PROJECT_REF)) {
    console.error('Refusing to run: this env points at the production database. These scripts are for test data.')
    process.exit(1)
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

export type SimTenant = { id: string; slug: string }

/** The tenant named by --tenant / --tenant-id (slug or uuid); bigcafe by default. */
export async function resolveTenant(db: SupabaseClient, args: string[]): Promise<SimTenant> {
  const raw = argValue(args, '--tenant', argValue(args, '--tenant-id', BIGCAFE_TENANT_ID))
  const { data, error } = await db
    .from('tenants')
    .select('id, slug')
    .eq(UUID_RE.test(raw) ? 'id' : 'slug', raw)
    .maybeSingle()
  if (error) throw new Error(`Tenant lookup failed: ${error.message}`)
  if (!data) {
    console.error(`Tenant not found: ${raw}`)
    process.exit(1)
  }
  return { id: data.id as string, slug: data.slug as string }
}

export function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/** --start-date / --end-date, defaulting to the 90 days that end yesterday (UTC). */
export function simRange(args: string[], now = new Date()): { startDate: string; endDate: string } {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1))
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - (DEFAULT_SIM_DAYS - 1))
  const startDate = argValue(args, '--start-date', fmtDate(start))
  const endDate = argValue(args, '--end-date', fmtDate(end))
  if (startDate > endDate) {
    console.error(`--start-date ${startDate} is after --end-date ${endDate}`)
    process.exit(1)
  }
  return { startDate, endDate }
}

export type MonthPeriod = { label: string; startAt: string; endAt: string; daysInPeriod: number }

/** Calendar months that lie entirely inside [startDate, endDate]; partial months are left open. */
export function wholeMonthsIn(startDate: string, endDate: string): MonthPeriod[] {
  const out: MonthPeriod[] = []
  const start = new Date(`${startDate}T00:00:00Z`)
  let y = start.getUTCFullYear()
  let m = start.getUTCMonth()
  if (start.getUTCDate() !== 1) m += 1
  for (;;) {
    const first = new Date(Date.UTC(y, m, 1))
    const last = new Date(Date.UTC(y, m + 1, 0))
    if (fmtDate(last) > endDate) break
    out.push({
      label: first.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      startAt: `${fmtDate(first)}T00:00:00Z`,
      endAt: `${fmtDate(last)}T23:59:59Z`,
      daysInPeriod: last.getUTCDate(),
    })
    y = first.getUTCFullYear()
    m = first.getUTCMonth() + 1
  }
  return out
}

/**
 * Prefix for simulated Square order ids. sales_transactions.square_order_id is unique across all
 * tenants, so each tenant gets its own prefix.
 */
export function simOrderPrefix(tenant: SimTenant): string {
  return `SIM-SALE-${tenant.id.slice(0, 8).toUpperCase()}-`
}

/** Square variation id of a simulated product's single size. Unique per tenant. */
export function simVariationId(catalogId: string): string {
  return catalogId.replace(/^SIM-/, 'SIM-VAR-')
}
