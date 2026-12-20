import { describe, it, expect } from 'vitest'
import { isManualSquareId, squareLinkStatus } from './square-link-status'

describe('squareLinkStatus', () => {
  it('is linked when a variation is set', () => {
    expect(
      squareLinkStatus({ square_item_id: 'OLD', square_catalog_item_id: 'ITEM', square_variation_id: 'VAR' })
    ).toBe('linked')
  })

  it('needs a variation when only the item is known', () => {
    expect(squareLinkStatus({ square_item_id: 'ITEM', square_catalog_item_id: 'ITEM', square_variation_id: null })).toBe(
      'needs_variation'
    )
  })

  it('needs a link when a Square id is stored but nothing is linked', () => {
    expect(squareLinkStatus({ square_item_id: 'YUBOOICHK5O743IFTXZE3SNR' })).toBe('needs_link')
  })

  it('is not a Square item for manual placeholders or empty ids', () => {
    expect(squareLinkStatus({ square_item_id: 'manual-2083cb8f' })).toBe('not_in_square')
    expect(squareLinkStatus({ square_item_id: '' })).toBe('not_in_square')
    expect(squareLinkStatus({})).toBe('not_in_square')
  })
})

describe('isManualSquareId', () => {
  it('treats manual- prefixes, blanks and missing values as manual', () => {
    expect(isManualSquareId('manual-x')).toBe(true)
    expect(isManualSquareId('  ')).toBe(true)
    expect(isManualSquareId(null)).toBe(true)
    expect(isManualSquareId('7GZTLYBBN4GGWHECKR2HBW2B')).toBe(false)
  })
})
