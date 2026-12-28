import { describe, expect, it } from 'vitest'

import { approvalPayload, draftFromEstimate, isEdited } from '../ai-recipe-draft'

const estimate = [
  { inventory_item_id: 'milk', quantity: 8, unit: 'oz', confidence: 0.9 },
  { inventory_item_id: 'cup', quantity: 1, unit: 'each', confidence: 0.95 },
]

describe('AI recipe review draft (MOK-180)', () => {
  it('starts unedited, with loss 0 and confidence kept for display', () => {
    const draft = draftFromEstimate(estimate)
    expect(draft[0]).toMatchObject({ qty: '8', unit: 'oz', loss_pct: '0', confidence: 0.9 })
    expect(isEdited(draft, draftFromEstimate(estimate))).toBe(false)
  })

  it('counts a changed quantity, a removed line or an added line as an edit', () => {
    const initial = draftFromEstimate(estimate)
    expect(isEdited([{ ...initial[0], qty: '9' }, initial[1]], initial)).toBe(true)
    expect(isEdited([initial[0]], initial)).toBe(true)
    expect(isEdited([...initial, { inventory_item_id: 'lid', qty: '1', unit: 'each', loss_pct: '0' }], initial)).toBe(true)
  })

  it('builds the approve body with numbers, and a blank loss % as 0', () => {
    const draft = draftFromEstimate(estimate)
    draft[0] = { ...draft[0], qty: '9.5', loss_pct: '' }
    expect(approvalPayload(draft)).toEqual({
      approved_ingredients: [
        { inventory_item_id: 'milk', qty: 9.5, unit: 'oz', loss_pct: 0 },
        { inventory_item_id: 'cup', qty: 1, unit: 'each', loss_pct: 0 },
      ],
    })
  })
})
