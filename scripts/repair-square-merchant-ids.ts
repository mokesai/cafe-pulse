/**
 * MOK-256: fill in the real Square merchant id for tenants that still have the
 * 'manual-entry' placeholder, so Square webhooks reach them.
 *
 * For each such tenant, asks Square which merchant the stored token belongs to
 * and writes that id. A tenant whose token Square rejects is listed for a
 * person; pass --tenant <slug> --token-file <file> to store a new token for it
 * (the file is read, never printed).
 *
 * Usage:
 *   npx tsx scripts/repair-square-merchant-ids.ts --env <file> [--apply]
 *   npx tsx scripts/repair-square-merchant-ids.ts --env <file> --tenant <slug> --token-file <file> [--apply]
 *
 * Dry run unless --apply.
 */
import { readFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { fetchMerchantId, PLACEHOLDER_MERCHANT_ID, type SquareEnvironment } from '../src/lib/square/merchant'

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

function client(args: string[]): { db: SupabaseClient; ref: string } {
  const file = arg(args, '--env')
  if (!file) throw new Error('--env <file> is required')
  const env = parse(readFileSync(file))
  const url = env.NEXT_PUBLIC_SUPABASE_URL
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('env file needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY')
  const ref = new URL(url).hostname.split('.')[0]
  return { db: createClient(url, key, { auth: { persistSession: false } }), ref }
}

type Tenant = { id: string; slug: string; square_environment: string | null; square_merchant_id: string | null }

async function merchantInUse(db: SupabaseClient, merchantId: string, tenantId: string): Promise<boolean> {
  const { data, error } = await db.from('tenants').select('id').eq('square_merchant_id', merchantId).neq('id', tenantId).limit(1)
  if (error) throw new Error(`merchant check failed: ${error.message}`)
  return (data ?? []).length > 0
}

async function main() {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const { db, ref } = client(args)
  console.log(`Project ${ref}. ${apply ? 'APPLYING changes' : 'Dry run: nothing is written'}`)

  const slug = arg(args, '--tenant')
  const tokenFile = arg(args, '--token-file')
  if (!!slug !== !!tokenFile) throw new Error('--tenant and --token-file go together')

  let fixed = 0
  let needsPerson = 0

  if (slug && tokenFile) {
    const token = readFileSync(tokenFile, 'utf8').trim()
    const { data: t, error } = await db.from('tenants').select('id, slug, square_environment, square_merchant_id').eq('slug', slug).maybeSingle<Tenant>()
    if (error || !t) throw new Error(`tenant ${slug} not found`)
    const environment = (t.square_environment === 'production' ? 'production' : 'sandbox') as SquareEnvironment
    const lookup = await fetchMerchantId(token, environment)
    if (!lookup.ok) throw new Error(`${slug}: ${lookup.message}`)
    if (await merchantInUse(db, lookup.merchantId, t.id)) throw new Error(`${slug}: merchant ${lookup.merchantId} already belongs to another tenant`)
    console.log(`  ${slug} (${environment}): store new token, merchant ${t.square_merchant_id ?? '(none)'} → ${lookup.merchantId}`)
    if (apply) {
      const { error: rpcErr } = await db.rpc('store_square_credentials_internal', {
        p_tenant_id: t.id,
        p_environment: environment,
        p_access_token: token,
        p_refresh_token: environment === 'sandbox' ? 'sandbox-no-refresh' : 'pending-oauth-refresh',
        p_merchant_id: lookup.merchantId,
        p_expires_at: environment === 'sandbox' ? '2099-12-31T23:59:59Z' : new Date(Date.now() + 30 * 86400_000).toISOString(),
      })
      if (rpcErr) throw new Error(`${slug}: store failed: ${rpcErr.message}`)
    }
    fixed++
  } else {
    const { data, error } = await db.from('tenants').select('id, slug, square_environment, square_merchant_id').eq('square_merchant_id', PLACEHOLDER_MERCHANT_ID)
    if (error) throw new Error(`tenant query failed: ${error.message}`)
    const tenants = (data ?? []) as Tenant[]
    console.log(`Tenants with the placeholder merchant id: ${tenants.length}`)

    for (const t of tenants) {
      const environment = (t.square_environment === 'production' ? 'production' : 'sandbox') as SquareEnvironment
      const { data: creds, error: credErr } = await db.rpc('get_tenant_square_credentials_internal', { p_tenant_id: t.id })
      const token = Array.isArray(creds) && creds[0]?.access_token
      if (credErr || !token) {
        console.log(`  NEEDS A PERSON ${t.slug}: no stored token`)
        needsPerson++
        continue
      }
      const lookup = await fetchMerchantId(token, environment)
      if (!lookup.ok) {
        console.log(`  NEEDS A PERSON ${t.slug}: ${lookup.message} Re-run with --tenant ${t.slug} --token-file <file>.`)
        needsPerson++
        continue
      }
      if (await merchantInUse(db, lookup.merchantId, t.id)) {
        console.log(`  NEEDS A PERSON ${t.slug}: merchant ${lookup.merchantId} already belongs to another tenant`)
        needsPerson++
        continue
      }
      console.log(`  ${t.slug} (${environment}): ${PLACEHOLDER_MERCHANT_ID} → ${lookup.merchantId}`)
      if (apply) {
        const { error: upErr } = await db.from('tenants').update({ square_merchant_id: lookup.merchantId }).eq('id', t.id).eq('square_merchant_id', PLACEHOLDER_MERCHANT_ID)
        if (upErr) throw new Error(`${t.slug}: update failed: ${upErr.message}`)
      }
      fixed++
    }
  }

  console.log(`Fixable: ${fixed}. Need a person: ${needsPerson}.`)
  if (apply) {
    console.log(JSON.stringify({ tag: 'audit', action: 'platform.repair_square_merchant_id', project: ref, fixed, needs_person: needsPerson, actor_id: null }))
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
