/**
 * MOK-246: repair recipe lines whose tenant_id disagrees with what they point at.
 *
 * Before the same-tenant trigger (migration 20261224140000), a recipe line could carry a
 * tenant_id different from its recipe's and its inventory item's. For each line in
 * cogs_product_recipe_lines, cogs_modifier_option_recipe_lines and
 * cogs_sellable_recipe_override_ops:
 * - If the parent (recipe or override) and every inventory item the line uses belong to one
 *   tenant, and only the line's tenant_id differs, the line's tenant_id is set to that tenant.
 *   What the line points at is not changed.
 * - Any other mix (the parent and the items disagree) is reported for a person and left alone.
 *
 * Dry run by default. Prints the target project before doing anything.
 *
 * Usage: npx tsx scripts/repair-cross-tenant-recipe-lines.ts --env <file> [--apply]
 */
import { readFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

type Spec = { table: string; parentTable: string; parentColumn: string; itemColumns: string[] }
type Finding = { table: string; rowId: string; lineTenant: string; parentTenant: string | null; itemTenants: string[]; fixTo: string | null }

const SPECS: Spec[] = [
  { table: 'cogs_product_recipe_lines', parentTable: 'cogs_product_recipes', parentColumn: 'recipe_id', itemColumns: ['inventory_item_id'] },
  { table: 'cogs_modifier_option_recipe_lines', parentTable: 'cogs_modifier_option_recipes', parentColumn: 'recipe_id', itemColumns: ['inventory_item_id'] },
  {
    table: 'cogs_sellable_recipe_override_ops', parentTable: 'cogs_sellable_recipe_overrides', parentColumn: 'override_id',
    itemColumns: ['target_inventory_item_id', 'new_inventory_item_id'],
  },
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

async function tenantMap(db: SupabaseClient, table: string): Promise<Map<string, string>> {
  const rows = await all<{ id: string; tenant_id: string }>(db, table, 'id, tenant_id')
  return new Map(rows.map(r => [r.id, r.tenant_id]))
}

async function main() {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const { db, ref } = client(args)
  console.log(`Project ${ref}. ${apply ? 'APPLYING changes' : 'Dry run: nothing is written'}`)

  const slugs = new Map((await all<{ id: string; slug: string }>(db, 'tenants', 'id, slug')).map(t => [t.id, t.slug]))
  const slug = (id: string | null) => (id ? slugs.get(id) ?? id : 'missing')
  const itemTenant = await tenantMap(db, 'inventory_items')

  const findings: Finding[] = []
  for (const spec of SPECS) {
    const parentTenant = await tenantMap(db, spec.parentTable)
    const rows = await all<Record<string, string | null>>(db, spec.table, `id, tenant_id, ${spec.parentColumn}, ${spec.itemColumns.join(', ')}`)
    for (const row of rows) {
      const lineTenant = row.tenant_id as string
      const parent = parentTenant.get(row[spec.parentColumn] as string) ?? null
      const items = spec.itemColumns.map(c => row[c]).filter((v): v is string => !!v).map(id => itemTenant.get(id) ?? 'missing')
      const all = [parent, ...items]
      if (all.every(t => t === lineTenant)) continue
      const others = new Set(all)
      const agreed = others.size === 1 && parent && parent !== 'missing' ? parent : null
      findings.push({ table: spec.table, rowId: row.id as string, lineTenant, parentTenant: parent, itemTenants: items, fixTo: agreed })
    }
  }

  const fixable = findings.filter(f => f.fixTo)
  const stuck = findings.filter(f => !f.fixTo)
  console.log(`Lines whose tenant disagrees with what they point at: ${findings.length}. Fixable: ${fixable.length}. Need a person: ${stuck.length}.`)

  const groups = new Map<string, number>()
  for (const f of fixable) {
    const k = `${f.table}: tenant ${slug(f.lineTenant)} → ${slug(f.fixTo)} (recipe and items are ${slug(f.fixTo)})`
    groups.set(k, (groups.get(k) ?? 0) + 1)
  }
  for (const [k, n] of groups) console.log(`  ${k} × ${n}`)
  for (const f of stuck) {
    console.log(`  NEEDS A PERSON ${f.table} row ${f.rowId}: line ${slug(f.lineTenant)}, parent ${slug(f.parentTenant)}, items ${f.itemTenants.map(slug).join('/')}`)
  }

  if (!apply || fixable.length === 0) return
  let done = 0
  for (const f of fixable) {
    const { error } = await db.from(f.table).update({ tenant_id: f.fixTo }).eq('id', f.rowId).eq('tenant_id', f.lineTenant)
    if (error) console.error(`  failed ${f.table} ${f.rowId}: ${error.message}`)
    else done++
  }
  console.log(JSON.stringify({ tag: 'audit', action: 'cogs.repair_line_tenant', project: ref, fixed: done, needs_person: stuck.length }))
}

main().catch(err => {
  console.error('❌', err instanceof Error ? err.message : err)
  process.exit(1)
})
