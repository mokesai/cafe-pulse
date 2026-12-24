/**
 * MOK-246: repair recipe lines that point at another tenant's inventory item.
 *
 * Before the same-tenant trigger (migration 20261224140000), recipe lines could reference any
 * tenant's inventory. For each such line in cogs_product_recipe_lines,
 * cogs_modifier_option_recipe_lines and cogs_sellable_recipe_override_ops, this looks for a
 * live item of the line's own tenant with the same name (case-insensitive) and pack size.
 * - One match: the line is moved to it.
 * - No match, or several: the line is reported and left alone.
 *
 * Dry run by default. Prints the target project before doing anything.
 *
 * Usage: npx tsx scripts/repair-cross-tenant-recipe-lines.ts --env <file> [--apply]
 */
import { readFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

type Item = { id: string; tenant_id: string; item_name: string; pack_size: number | null; deleted_at: string | null }
type Fix = { table: string; rowId: string; column: string; tenantId: string; from: Item; to: Item | null; reason?: string }

const TABLES: Array<{ table: string; columns: string[] }> = [
  { table: 'cogs_product_recipe_lines', columns: ['inventory_item_id'] },
  { table: 'cogs_modifier_option_recipe_lines', columns: ['inventory_item_id'] },
  { table: 'cogs_sellable_recipe_override_ops', columns: ['target_inventory_item_id', 'new_inventory_item_id'] },
]

function client(args: string[]): { db: SupabaseClient; ref: string } {
  const i = args.indexOf('--env')
  if (i < 0 || !args[i + 1]) throw new Error('--env <file> is required')
  const env = parse(readFileSync(args[i + 1]))
  const url = env.NEXT_PUBLIC_SUPABASE_URL
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('env file needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY')
  const ref = new URL(url).hostname.split('.')[0]
  return { db: createClient(url, key, { auth: { persistSession: false } }), ref }
}

async function all<T>(db: SupabaseClient, table: string, select: string): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select(select).order('id').range(from, from + 999)
    if (error) throw new Error(`${table}: ${error.message}`)
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < 1000) return out
  }
}

const key = (tenantId: string, name: string, pack: number | null) => `${tenantId}|${name.trim().toLowerCase()}|${pack && pack > 1 ? pack : 1}`

async function main() {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const { db, ref } = client(args)
  console.log(`Project ${ref}. ${apply ? 'APPLYING changes' : 'Dry run: nothing is written'}`)

  const items = await all<Item>(db, 'inventory_items', 'id, tenant_id, item_name, pack_size, deleted_at')
  const byId = new Map(items.map(i => [i.id, i]))
  const byKey = new Map<string, Item[]>()
  for (const i of items) {
    if (i.deleted_at) continue
    const k = key(i.tenant_id, i.item_name, i.pack_size)
    byKey.set(k, [...(byKey.get(k) ?? []), i])
  }

  const fixes: Fix[] = []
  for (const { table, columns } of TABLES) {
    const rows = await all<Record<string, string | null>>(db, table, `id, tenant_id, ${columns.join(', ')}`)
    for (const row of rows) {
      for (const column of columns) {
        const ref = row[column]
        if (!ref) continue
        const from = byId.get(ref)
        if (!from || from.tenant_id === row.tenant_id) continue
        const matches = byKey.get(key(row.tenant_id as string, from.item_name, from.pack_size)) ?? []
        fixes.push({
          table, rowId: row.id as string, column, tenantId: row.tenant_id as string, from,
          to: matches.length === 1 ? matches[0] : null,
          reason: matches.length === 0 ? 'no same-name item in this tenant' : matches.length > 1 ? `${matches.length} same-name items` : undefined,
        })
      }
    }
  }

  const fixable = fixes.filter(f => f.to)
  const stuck = fixes.filter(f => !f.to)
  console.log(`Cross-tenant references: ${fixes.length}. Fixable: ${fixable.length}. Need a person: ${stuck.length}.`)
  const summary = new Map<string, number>()
  for (const f of fixable) summary.set(`${f.table}.${f.column}: ${f.from.item_name}`, (summary.get(`${f.table}.${f.column}: ${f.from.item_name}`) ?? 0) + 1)
  for (const [k, n] of summary) console.log(`  ${k} × ${n}`)
  for (const f of stuck) console.log(`  STUCK ${f.table}.${f.column} row ${f.rowId}: ${f.from.item_name} (${f.reason})`)

  if (!apply || fixable.length === 0) return
  let done = 0
  for (const f of fixable) {
    const { error } = await db.from(f.table).update({ [f.column]: f.to!.id }).eq('id', f.rowId).eq('tenant_id', f.tenantId)
    if (error) console.error(`  failed ${f.table} ${f.rowId}: ${error.message}`)
    else done++
  }
  console.log(JSON.stringify({ tag: 'audit', action: 'cogs.repair_cross_tenant_lines', project: ref, fixed: done, stuck: stuck.length }))
}

main().catch(err => {
  console.error('❌', err instanceof Error ? err.message : err)
  process.exit(1)
})
