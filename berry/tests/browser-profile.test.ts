import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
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
