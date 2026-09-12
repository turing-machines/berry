import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"

const { AccountLogin } = createRequire(import.meta.url)("../clients/desktop/account-login.cjs")

test("Desktop sign-in opens an external browser and accepts only its single-use loopback callback", async () => {
  let report!: (url: string) => void
  const opened = new Promise<string>(resolve => { report = resolve })
  const redeemed: string[] = []
  const login = new AccountLogin({ origin: "https://accounts.example", open: async (url: string) => report(url), redeem: async (token: string) => { redeemed.push(token) } })
  const running = login.run("google")
  const entry = new URL(await opened)
  assert.equal(entry.origin, "https://accounts.example")
  assert.equal(entry.searchParams.get("provider"), "google")
  const callback = new URL(entry.searchParams.get("desktop")!)
  assert.equal(callback.hostname, "127.0.0.1")
  const wrong = new URL(callback)
  wrong.pathname = "/complete/forged"
  assert.equal((await fetch(wrong)).status, 404)
  assert.equal((await fetch(callback)).status, 400)
  await assert.rejects(login.run("apple"), /already open/)
  callback.searchParams.set("token", "a".repeat(32))
  const response = await fetch(callback)
  assert.equal(response.status, 200)
  assert.match(await response.text(), /Return to Berry/)
  await running
  assert.deepEqual(redeemed, ["a".repeat(32)])
  await assert.rejects(fetch(callback))
})

test("Desktop sign-in cancellation and timeout close the callback and cancel token exchange", async () => {
  let report!: (url: string) => void
  const opened = new Promise<string>(resolve => { report = resolve })
  const login = new AccountLogin({ origin: "https://accounts.example", open: async (url: string) => report(url), redeem: async () => {} })
  const running = login.run("apple")
  const rejected = assert.rejects(running, /cancelled/)
  const callback = new URL(new URL(await opened).searchParams.get("desktop")!)
  login.close()
  await rejected
  await assert.rejects(fetch(callback))
  const expired = new AccountLogin({ origin: "https://accounts.example", timeoutMs: 20, open: () => new Promise(() => {}), redeem: async () => {} })
  await assert.rejects(expired.run("google"), /timed out/)
})
