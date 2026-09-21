import assert from "node:assert/strict"
import test from "node:test"
import { StorePurchaseFlow } from "../clients/app/src/store-purchase-flow.ts"

test("store callbacks share verification and never finish a rejected purchase", async () => {
  let verified = 0, finished = 0, release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const flow = new StorePurchaseFlow(async () => { verified++; await pending }, async () => { finished++ }, () => true)
  const first = flow.accept("receipt", {}), duplicate = flow.accept("receipt", {})
  assert.equal(first, duplicate); assert.equal(verified, 1); assert.equal(finished, 0)
  release(); await first; assert.equal(finished, 1)
  const refused = new StorePurchaseFlow(async () => { throw new Error("owned elsewhere") }, async () => { finished++ }, () => true)
  await assert.rejects(refused.accept("foreign", {}), /owned elsewhere/)
  assert.equal(finished, 1)
})
test("an account screen retired during verification leaves the transaction recoverable", async () => {
  let current = true, finished = 0, release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const flow = new StorePurchaseFlow(async () => pending, async () => { finished++ }, () => current)
  const result = flow.accept("receipt", {})
  current = false; release()
  await assert.rejects(result, /Sign in again/)
  assert.equal(finished, 0)
})
