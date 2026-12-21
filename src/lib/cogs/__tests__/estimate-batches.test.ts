import { describe, expect, it } from 'vitest'
import { batchSize, DAILY_ESTIMATE_LIMIT, estimateCostPerProduct, MAX_BATCH_SIZE } from '../estimate-batches'
import { batchProgress, isStalled, STALL_MS } from '@/components/admin/cogs/estimate-batch-progress'

describe('batchSize (MOK-181)', () => {
  it('caps at 25 per batch', () => {
    expect(batchSize(undefined, 0, 400)).toBe(MAX_BATCH_SIZE)
    expect(batchSize(100, 0, 400)).toBe(MAX_BATCH_SIZE)
    expect(batchSize(5, 0, 400)).toBe(5)
  })

  it('never exceeds what is missing or what is left of the daily limit', () => {
    expect(batchSize(25, 0, 3)).toBe(3)
    expect(batchSize(25, DAILY_ESTIMATE_LIMIT - 10, 400)).toBe(10)
    expect(batchSize(25, DAILY_ESTIMATE_LIMIT, 400)).toBe(0)
    expect(batchSize(25, DAILY_ESTIMATE_LIMIT + 5, 400)).toBe(0)
  })
})

describe('estimateCostPerProduct', () => {
  it('grows with the ingredient list and stays around a cent for a typical cafe', () => {
    const small = estimateCostPerProduct(50)
    const large = estimateCostPerProduct(300)
    expect(large).toBeGreaterThan(small)
    expect(small).toBeGreaterThan(0.005)
    expect(large).toBeLessThan(0.05)
  })
})

describe('batch progress', () => {
  const counts = { queued: 2, running: 1, done: 5, skipped: 1, failed: 1 }

  it('counts finished items', () => {
    expect(batchProgress({ total: 10, counts })).toEqual({ finished: 7, pct: 70 })
    expect(batchProgress({ total: 0, counts: { ...counts, done: 0, skipped: 0, failed: 0 } })).toEqual({ finished: 0, pct: 0 })
  })

  it('calls a running batch stalled after 3 quiet minutes', () => {
    const now = Date.parse('2026-12-20T12:00:00Z')
    const recent = new Date(now - 60_000).toISOString()
    const old = new Date(now - STALL_MS - 1000).toISOString()
    expect(isStalled({ status: 'running', created_at: old, last_activity_at: recent }, now)).toBe(false)
    expect(isStalled({ status: 'running', created_at: old, last_activity_at: old }, now)).toBe(true)
    expect(isStalled({ status: 'running', created_at: old, last_activity_at: null }, now)).toBe(true)
    expect(isStalled({ status: 'done', created_at: old, last_activity_at: old }, now)).toBe(false)
  })
})
