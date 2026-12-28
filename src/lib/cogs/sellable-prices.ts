/**
 * MOK-184: keep cogs_sellable_prices in step with the Square catalog.
 *
 * Prices are dated: a change closes the open row and opens a new one, so a past
 * period keeps the price that applied then. Variations with no fixed price
 * (variable pricing, or price removed in Square) close any open row.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export interface OpenPrice {
  id: string
  sellable_id: string
  price_cents: number
  currency: string
}

/** What the catalog says now. `price_cents: null` means Square has no fixed price. */
export interface CatalogPrice {
  sellable_id: string
  price_cents: number | null
  currency: string
}

export interface PricePlan {
  /** Open rows to close (their price changed or went away). */
  closeIds: string[]
  /** New open rows. */
  insert: Array<{ sellable_id: string; price_cents: number; currency: string }>
  unchanged: number
  /** Sellables with no fixed price in Square (variable pricing or none set). */
  withoutPrice: number
}

/** Square ITEM_VARIATION → price in cents, or null when it has no fixed price. */
export function catalogVariationPrice(variation: {
  pricing_type?: string
  price_money?: { amount?: number | string | bigint | null; currency?: string | null } | null
}): { price_cents: number | null; currency: string } {
  const currency = variation.price_money?.currency || 'USD'
  if (variation.pricing_type && variation.pricing_type !== 'FIXED_PRICING') return { price_cents: null, currency }
  const raw = variation.price_money?.amount
  if (raw === undefined || raw === null) return { price_cents: null, currency }
  const cents = Number(raw)
  return Number.isFinite(cents) && cents >= 0 ? { price_cents: Math.round(cents), currency } : { price_cents: null, currency }
}

export function planPriceChanges(open: OpenPrice[], catalog: CatalogPrice[]): PricePlan {
  const openBySellable = new Map(open.map(p => [p.sellable_id, p]))
  const plan: PricePlan = { closeIds: [], insert: [], unchanged: 0, withoutPrice: 0 }
  const seen = new Set<string>()

  for (const c of catalog) {
    if (seen.has(c.sellable_id)) continue
    seen.add(c.sellable_id)
    const current = openBySellable.get(c.sellable_id)

    if (c.price_cents === null) {
      plan.withoutPrice += 1
      if (current) plan.closeIds.push(current.id)
      continue
    }
    if (current && current.price_cents === c.price_cents && current.currency === c.currency) {
      plan.unchanged += 1
      continue
    }
    if (current) plan.closeIds.push(current.id)
    plan.insert.push({ sellable_id: c.sellable_id, price_cents: c.price_cents, currency: c.currency })
  }
  return plan
}

/** Load the open price of every sellable in the tenant. */
export async function loadOpenPrices(supabase: SupabaseClient, tenantId: string): Promise<OpenPrice[]> {
  const out: OpenPrice[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('cogs_sellable_prices')
      .select('id, sellable_id, price_cents, currency')
      .eq('tenant_id', tenantId)
      .is('effective_to', null)
      .order('id')
      .range(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as OpenPrice[]))
    if (!data || data.length < 1000) break
  }
  return out
}

/**
 * Apply a plan: close first, then insert, so the one-open-row index holds.
 * Every write is scoped to the tenant.
 */
export async function applyPricePlan(
  supabase: SupabaseClient,
  tenantId: string,
  plan: PricePlan,
  opts: { at?: Date; source?: 'square_catalog' | 'simulation' } = {},
): Promise<void> {
  const at = (opts.at ?? new Date()).toISOString()
  for (let i = 0; i < plan.closeIds.length; i += 200) {
    const { error } = await supabase
      .from('cogs_sellable_prices')
      .update({ effective_to: at })
      .eq('tenant_id', tenantId)
      .in('id', plan.closeIds.slice(i, i + 200))
    if (error) throw new Error(`closing prices: ${error.message}`)
  }
  for (let i = 0; i < plan.insert.length; i += 500) {
    const rows = plan.insert.slice(i, i + 500).map(r => ({
      ...r,
      tenant_id: tenantId,
      source: opts.source ?? 'square_catalog',
      effective_from: at,
    }))
    const { error } = await supabase.from('cogs_sellable_prices').insert(rows)
    if (error) throw new Error(`inserting prices: ${error.message}`)
  }
}
