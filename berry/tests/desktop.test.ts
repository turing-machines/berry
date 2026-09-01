import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import test from "node:test"

const require = createRequire(import.meta.url)
const { externalHttpUrl } = require("../clients/desktop/external-url.cjs") as Readonly<{
  externalHttpUrl(raw: string): string | undefined
}>

test("the desktop shell exports only absolute HTTP(S), never its berry origin or an OS scheme", () => {
  assert.equal(externalHttpUrl("https://example.com/report"), "https://example.com/report")
  assert.equal(externalHttpUrl("http://127.0.0.1:7317/"), "http://127.0.0.1:7317/")
  assert.equal(externalHttpUrl("berry://app/dashboard.py"), undefined)
  assert.equal(externalHttpUrl("dashboard.py"), undefined)
  assert.equal(externalHttpUrl("file:///workspace/dashboard.py"), undefined)
  assert.equal(externalHttpUrl("ms-windows-store://pdp/"), undefined)
})

test("the packaged desktop carries its external-URL gate", () => {
  const manifest = readFileSync(new URL("../clients/desktop/electron-builder.yml", import.meta.url), "utf8")
  assert.match(manifest, /^\s*- external-url\.cjs$/m)
})
