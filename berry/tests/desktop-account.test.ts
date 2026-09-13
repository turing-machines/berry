import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"

const { AccountLogin } = createRequire(import.meta.url)("../clients/desktop/account-login.cjs")
const { browserCandidates } = createRequire(import.meta.url)("../clients/desktop/account-browser.cjs")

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
  const token = "aB0-_".repeat(6) + "_-"
  callback.searchParams.set("token", token)
  const response = await fetch(callback)
  assert.equal(response.status, 200)
  assert.match(await response.text(), /Return to Berry/)
  await running
  assert.deepEqual(redeemed, [token])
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

test("generic Desktop account handoff lets the shared welcome page offer email and social providers", async () => {
  let opened!: (url: string) => void
  const ready = new Promise<string>(resolve => { opened = resolve })
  const login = new AccountLogin({ origin: "https://accounts.example", open: async (url: string) => opened(url), redeem: async () => {} })
  const cancelled = assert.rejects(login.run(), /cancelled/)
  const entry = new URL(await ready)
  assert.equal(entry.searchParams.has("provider"), false)
  assert.ok(entry.searchParams.has("desktop"))
  await login.cancel()
  await cancelled
})

test("Closing the browser releases sign-in for immediate retry and invalidates the old callback", async () => {
  const callbacks: URL[] = []
  let close!: (error: Error) => void
  let opened!: () => void
  let ready = new Promise<void>(resolve => { opened = resolve })
  const login = new AccountLogin({ origin: "https://accounts.example", open: (url: string) => {
    callbacks.push(new URL(new URL(url).searchParams.get("desktop")!))
    opened()
    return new Promise((_, reject) => { close = reject })
  }, redeem: async () => {} })
  const first = assert.rejects(login.run("google"), /window closed/)
  await ready
  close(new Error("Sign-in window closed"))
  await first
  await assert.rejects(fetch(callbacks[0]!))
  ready = new Promise<void>(resolve => { opened = resolve })
  const second = assert.rejects(login.run("google"), /cancelled/)
  await ready
  assert.notEqual(callbacks[0]!.href, callbacks[1]!.href)
  await login.cancel()
  await second
  await assert.rejects(fetch(callbacks[1]!))
})

test("Cancellation drains an aborted token exchange before another identity attempt", async () => {
  let opened!: (url: string) => void
  const ready = new Promise<string>(resolve => { opened = resolve })
  let exchanging!: () => void
  const started = new Promise<void>(resolve => { exchanging = resolve })
  let stopped = false
  const login = new AccountLogin({ origin: "https://accounts.example", open: async (url: string) => opened(url),
    redeem: async (_token: string, signal: AbortSignal) => {
      exchanging()
      await new Promise<void>(resolve => signal.addEventListener("abort", () => setTimeout(resolve, 20), { once: true }))
      stopped = true
      signal.throwIfAborted()
    },
  })
  const running = assert.rejects(login.run("google"), /cancelled/)
  const callback = new URL(new URL(await ready).searchParams.get("desktop")!)
  callback.searchParams.set("token", "a".repeat(32))
  const response = fetch(callback).catch(() => undefined)
  await started
  await login.cancel()
  assert.equal(stopped, true)
  await running
  await response
  const retry = assert.rejects(login.run("apple"), /cancelled/)
  await login.cancel()
  await retry
})

test("Browser discovery uses installed Chrome locations on each desktop platform", () => {
  assert.deepEqual(browserCandidates("win32", { LOCALAPPDATA: "C:\\Users\\Test User\\AppData\\Local", PROGRAMFILES: "C:\\Program Files" }), [
    "C:\\Users\\Test User\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ])
  assert.ok(browserCandidates("darwin", {}).includes("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
  assert.ok(browserCandidates("linux", { PATH: "/usr/bin" }).includes("/usr/bin/google-chrome"))
})
