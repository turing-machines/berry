import assert from "node:assert/strict"
import test from "node:test"
import { CoalescedStore } from "../clients/app/src/coalesced-store.ts"

test("a stale window flush preserves another window's independent preferences and retries failed writes", () => {
  const storage = new Map<string, string>()
  let fail = false
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { if (fail) throw new Error("full"); storage.set(key, value) },
  } })
  type Preferences = { open: boolean; theme: string }
  const make = () => new CoalescedStore<Preferences>("preferences", text => text === null ? { open: false, theme: "system" } : JSON.parse(text), JSON.stringify,
    (previous, next, current) => ({ open: previous.open === next.open ? current.open : next.open, theme: previous.theme === next.theme ? current.theme : next.theme }))
  const a = make(), b = make()
  const old = b.held()
  a.save({ ...a.held(), open: true }); a.flush()
  b.save(old); b.flush()
  assert.equal(make().held().open, true, "initial save in another tab cannot close the panel")
  b.save({ ...old, theme: "dark" }); b.flush()
  a.flush()
  assert.deepEqual(make().held(), { open: true, theme: "dark" }, "pagehide without a change cannot restore an old theme")
  a.save({ ...a.held(), open: false })
  fail = true
  assert.throws(() => a.flush(true), /could not be saved/)
  fail = false
  a.flush(true)
  assert.deepEqual(make().held(), { open: false, theme: "dark" })
  delete (globalThis as { localStorage?: unknown }).localStorage
})
