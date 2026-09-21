import assert from "node:assert/strict"
import test from "node:test"
import { remainingUsage, usageNotice } from "../clients/app/src/account-usage.ts"
import { AccountClient, planNotice, type AccountPlan, type Balance } from "../clients/app/src/account-client.ts"

test("usage distinguishes reserved capacity, exhaustion, ended access and billing review without guessing a reset", async () => {
  const plan: AccountPlan = { plans: [], current: "trial", checkout: false, limits: null }
  const balance: Balance = { available: "1", charged: "9000000000", held: "0", deficit: "0" }
  assert.equal(remainingUsage(balance.available), "Less than $0.01", "a usable positive remainder must not display as zero")
  assert.match(usageNotice(plan, balance), /only be charged if you choose/)
  assert.match(usageNotice(plan, { ...balance, available: "0", held: "100" }), /reserved for work in progress/)
  assert.match(usageNotice(plan, { ...balance, available: "0" }), /used your trial allowance/)
  assert.match(usageNotice({ ...plan, current: null }, balance), /No active trial/)
  assert.match(usageNotice({ ...plan, current: "plus" }, { ...balance, available: "0" }), /next paid renewal/)
  assert.match(usageNotice(plan, { ...balance, deficit: "1" }), /billing review/)
  assert.match(usageNotice({ ...plan, subscriptionStatus: "past_due" }, balance), /payment needs attention/)
  assert.ok(planNotice("budget_exhausted"))
  const client = new AccountClient("https://berry.test", async () => Response.json({ user: { id: "fixture" } }))
  assert.equal(await client.recoveryRoute("budget_exhausted"), "/profile?notice=budget_exhausted#plan")
})
