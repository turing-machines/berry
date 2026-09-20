import assert from "node:assert/strict"
import test from "node:test"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserProfile } from "../adapters/browser/browser-profile.ts"

test("native profile data survives owner close, with exclusive concurrent leases", t => {
  const root = mkdtempSync(join(tmpdir(), "berry-profiles-test-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const first = new BrowserProfile(root), second = new BrowserProfile(root)
  writeFileSync(join(first.directory, "Cookies"), "native fixture")
  assert.notEqual(first.directory, second.directory)
  first.close()
  const next = new BrowserProfile(root)
  assert.equal(next.directory, first.directory)
  assert.equal(readFileSync(join(next.directory, "Cookies"), "utf8"), "native fixture")
  next.close(); second.close()
})

test("a Chromium lock that names another host is cleared under the lease, and one of this host is Chromium's to settle", t => {
  const root = mkdtempSync(join(tmpdir(), "berry-profiles-test-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const held = (name: string): boolean => { try { lstatSync(join(root, "0", name)); return true } catch { return false } }
  mkdirSync(join(root, "0"), { recursive: true })
  writeFileSync(join(root, "0", "Cookies"), "native fixture")
  // The lock a killed Chromium left in a replaced container (hosted 2026-09-19): dangling links, as Chromium writes them.
  symlinkSync("46dd084776fd-100", join(root, "0", "SingletonLock"))
  symlinkSync("/tmp/.org.chromium.Chromium.gone/SingletonSocket", join(root, "0", "SingletonSocket"))
  symlinkSync("1234567890", join(root, "0", "SingletonCookie"))
  const replaced = new BrowserProfile(root)
  assert.equal(replaced.directory, join(root, "0"))
  assert.deepEqual(["SingletonLock", "SingletonSocket", "SingletonCookie"].map(held), [false, false, false])
  assert.equal(readFileSync(join(root, "0", "Cookies"), "utf8"), "native fixture")
  replaced.close()
  symlinkSync(`${hostname()}-${process.pid}`, join(root, "0", "SingletonLock"))
  const same = new BrowserProfile(root)
  assert.equal(held("SingletonLock"), true)
  same.close()
  assert.equal(existsSync(join(root, "0.lease")), false)
})
