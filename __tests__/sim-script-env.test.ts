import { describe, expect, it } from 'vitest'
import { simOrderPrefix, simRange, wholeMonthsIn } from '../scripts/sim-script-env'
import { SIM_PRODUCTS, SIM_RECIPES, SIM_INVENTORY } from '../scripts/sim-catalog'

describe('simulation date range (MOK-262)', () => {
  it('defaults to the 90 days that end yesterday', () => {
    expect(simRange([], new Date('2026-12-20T15:00:00Z'))).toEqual({ startDate: '2026-09-21', endDate: '2026-12-19' })
  })

  it('takes --start-date and --end-date', () => {
    expect(simRange(['--start-date', '2026-11-01', '--end-date', '2026-11-30'])).toEqual({ startDate: '2026-11-01', endDate: '2026-11-30' })
  })

  it('closes only whole months', () => {
    expect(wholeMonthsIn('2026-09-21', '2026-12-19').map(m => m.label)).toEqual(['October 2026', 'November 2026'])
    expect(wholeMonthsIn('2026-11-01', '2026-11-30')).toEqual([
      { label: 'November 2026', startAt: '2026-11-01T00:00:00Z', endAt: '2026-11-30T23:59:59Z', daysInPeriod: 30 },
    ])
    expect(wholeMonthsIn('2026-12-01', '2027-02-28').map(m => m.daysInPeriod)).toEqual([31, 31, 28])
    expect(wholeMonthsIn('2026-11-02', '2026-11-30')).toEqual([])
  })

  it('gives each tenant its own sales order ids', () => {
    const a = simOrderPrefix({ id: '4fa1cbbe-49ff-4cde-a686-8d34252945b4', slug: 'bigcafe' })
    const b = simOrderPrefix({ id: '00000000-0000-0000-0000-000000000001', slug: 'littlecafe' })
    expect(a).not.toBe(b)
    expect(a.startsWith('SIM-SALE-')).toBe(true)
  })
})

describe('simulation catalog', () => {
  it('menu weights add up to 1', () => {
    expect(SIM_PRODUCTS.reduce((s, p) => s + p.weight, 0)).toBeCloseTo(1, 6)
  })

  it('recipes only use simulated inventory and menu items', () => {
    const items = new Set(SIM_INVENTORY.map(i => i.item_name))
    const menu = new Set(SIM_PRODUCTS.map(p => p.name))
    for (const [product, lines] of Object.entries(SIM_RECIPES)) {
      expect(menu.has(product)).toBe(true)
      for (const l of lines) expect(items.has(l.item)).toBe(true)
    }
  })
})
