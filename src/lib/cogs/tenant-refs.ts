import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'

/**
 * MOK-246: ids sent by a client must belong to the caller's tenant before a COGS row points at
 * them. The database trigger `enforce_same_tenant_references` is the backstop; this check runs
 * first so the route answers 400 with the bad ids, and writes nothing.
 */
export type TenantRefTable =
  | 'inventory_items'
  | 'cogs_products'
  | 'cogs_sellables'
  | 'cogs_modifier_sets'
  | 'cogs_modifier_options'

export type TenantRefs = Partial<Record<TenantRefTable, Array<string | null | undefined>>>

/** Ids, per table, that are not live rows of the tenant. Empty when everything checks out. */
export async function findForeignRefs(
  supabase: SupabaseClient,
  tenantId: string,
  refs: TenantRefs,
): Promise<Partial<Record<TenantRefTable, string[]>>> {
  const bad: Partial<Record<TenantRefTable, string[]>> = {}
  for (const [table, raw] of Object.entries(refs) as Array<[TenantRefTable, Array<string | null | undefined>]>) {
    const ids = [...new Set((raw ?? []).filter((v): v is string => typeof v === 'string' && v.length > 0))]
    if (ids.length === 0) continue
    let query = supabase.from(table).select('id').eq('tenant_id', tenantId).in('id', ids)
    if (table === 'inventory_items') query = query.is('deleted_at', null)
    const { data, error } = await query
    if (error) throw new Error(`check ${table} ids: ${error.message}`)
    const found = new Set((data ?? []).map(r => (r as { id: string }).id))
    const missing = ids.filter(id => !found.has(id))
    if (missing.length > 0) bad[table] = missing
  }
  return bad
}

/** A 400 response naming the ids that aren't the tenant's, or null when all are. */
export async function rejectForeignRefs(
  supabase: SupabaseClient,
  tenantId: string,
  refs: TenantRefs,
): Promise<NextResponse | null> {
  const bad = await findForeignRefs(supabase, tenantId, refs)
  if (Object.keys(bad).length === 0) return null
  return NextResponse.json(
    { error: 'Some referenced records do not exist for this tenant.', unknown_ids: bad },
    { status: 400 },
  )
}

/** Structured audit line for a COGS mutation. */
export function auditCogs(action: string, tenantId: string, actorId: string | null | undefined, details: Record<string, unknown> = {}) {
  console.info(JSON.stringify({ tag: 'audit', action, tenant_id: tenantId, actor_id: actorId ?? null, ...details }))
}
