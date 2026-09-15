import assert from "node:assert/strict"
import test from "node:test"
import { RetryBackoff } from "../adapters/models/responses/retry-backoff.ts"

test("transport backoff grows exponentially to a cap and jitter spreads clients", () => {
  const slow = new RetryBackoff(() => 1)
  const fast = new RetryBackoff(() => 0)
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 20].map(n => slow.delay(n)), [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000])
  assert.equal(fast.delay(3), 1600)
  assert.throws(() => slow.delay(0), /invalid/)
})

test("Retry-After seconds and dates are minimums, including beyond the local backoff cap", () => {
  const now = Date.UTC(2026, 0, 1)
  const policy = new RetryBackoff(() => 1, () => now)
  const headers = (value: string) => new Headers({ "retry-after": value })
  assert.equal(policy.delay(1, headers("90")), 90000)
  assert.equal(policy.delay(2, headers(new Date(now + 12000).toUTCString())), 12000)
  assert.equal(policy.delay(3, headers("0.5")), 2000)
  assert.equal(policy.delay(1, headers("invalid")), 500)
  assert.equal(policy.delay(1, headers(new Date(now - 10000).toUTCString())), 500)
})
