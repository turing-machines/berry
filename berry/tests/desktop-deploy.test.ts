import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"

const { mirror } = createRequire(import.meta.url)("../clients/desktop/after-pack.cjs")

test("unpacked Desktop updates retire only delivered files and preserve neighboring operator data", t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-deploy-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const source = join(directory, "source"), target = join(directory, "target")
  mkdirSync(join(source, "resources"), { recursive: true })
  mkdirSync(target)
  writeFileSync(join(source, "Berry.exe"), "first")
  writeFileSync(join(source, "resources", "retired.bin"), "old")
  writeFileSync(join(target, "notes.txt"), "keep")
  mirror(source, target)
  writeFileSync(join(target, "resources", "user.txt"), "keep too")
  writeFileSync(join(source, "Berry.exe"), "second")
  rmSync(join(source, "resources", "retired.bin"))
  mirror(source, target)
  assert.equal(readFileSync(join(target, "Berry.exe"), "utf8"), "second")
  assert.equal(existsSync(join(target, "resources", "retired.bin")), false)
  assert.equal(readFileSync(join(target, "notes.txt"), "utf8"), "keep")
  assert.equal(readFileSync(join(target, "resources", "user.txt"), "utf8"), "keep too")
  writeFileSync(join(target, ".berry-desktop-files.json"), JSON.stringify(["../outside"]))
  assert.throws(() => mirror(source, target), /Invalid Desktop deployment manifest/)
})
