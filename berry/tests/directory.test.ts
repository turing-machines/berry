import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { Machine, VolatileRoot } from "../machine.ts"
import { Memory } from "../memory/memory.ts"
import { DirectoryBundle } from "../scripts/directory.ts"
import { Tools } from "../world/tool.ts"

test("DirectoryBundle round-trips a nested directory through one closed graph", async (t) => {
  const source = mkdtempSync(join(tmpdir(), "berry-source-"))
  const target = mkdtempSync(join(tmpdir(), "berry-target-"))
  t.after(() => {
    rmSync(source, { recursive: true })
    rmSync(target, { recursive: true })
  })
  mkdirSync(join(source, "nested"))
  writeFileSync(join(source, "a.txt"), "alpha")
  writeFileSync(join(source, "nested", "b.bin"), new Uint8Array([0, 1, 2, 255]))
  const captured = await DirectoryBundle.capture(source)
  const decoded = DirectoryBundle.decode(captured.bundle.encode())
  assert.equal(decoded.root.value, captured.root.value)
  decoded.install(target)
  assert.equal(readFileSync(join(target, "a.txt"), "utf8"), "alpha")
  assert.deepEqual([...readFileSync(join(target, "nested", "b.bin"))], [0, 1, 2, 255])
})

test("a transferred named image exposes system.md by a typed address", async (t) => {
  const source = mkdtempSync(join(tmpdir(), "berry-image-"))
  t.after(() => rmSync(source, { recursive: true }))
  writeFileSync(join(source, "system.md"), "system words")
  writeFileSync(join(source, "routine.md"), "routine words")
  const captured = await DirectoryBundle.capture(source)
  const memory = Memory.volatile()
  const machine = new Machine({ memory, model: new ScriptedModel([]), tools: new Tools([]), root: new VolatileRoot() })
  machine.start(captured.bundle)
  assert.match(machine.context().system.text, /system words/)
  assert.equal(memory.read(captured.root)?.parents.length, 2)
})
