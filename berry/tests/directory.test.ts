import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { FileSystem } from "../adapters/file-system.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { Machine } from "../machine.ts"
import { Bundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import { Tools } from "../world/tool.ts"

const MACHINE_LIMITS = { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 }

test("FileSystem round-trips a nested directory through one closed graph", (t) => {
  const source = mkdtempSync(join(tmpdir(), "berry-source-"))
  const target = mkdtempSync(join(tmpdir(), "berry-target-"))
  t.after(() => {
    rmSync(source, { recursive: true })
    rmSync(target, { recursive: true })
  })
  mkdirSync(join(source, "nested"))
  mkdirSync(join(source, "empty"))
  writeFileSync(join(source, "a.txt"), "alpha")
  writeFileSync(join(source, "nested", "b.bin"), new Uint8Array([0, 1, 2, 255]))
  const files = new FileSystem()
  const sourceMemory = Memory.volatile()
  const root = files.capture(source, sourceMemory)
  const bundle = Bundle.decode(Bundle.capture(sourceMemory, [root]).encode())
  const targetMemory = Memory.volatile()
  const [installed] = bundle.install(targetMemory)
  assert.equal(installed?.value, root.value)
  files.materialize(root, targetMemory, target)
  assert.equal(readFileSync(join(target, "a.txt"), "utf8"), "alpha")
  assert.deepEqual([...readFileSync(join(target, "nested", "b.bin"))], [0, 1, 2, 255])
  assert.equal(statSync(join(target, "empty")).isDirectory(), true)
})

test("a transferred namespace Tree exposes system.md by a typed address", (t) => {
  const source = mkdtempSync(join(tmpdir(), "berry-namespace-"))
  t.after(() => rmSync(source, { recursive: true }))
  writeFileSync(join(source, "system.md"), "system words")
  writeFileSync(join(source, "routine.md"), "routine words")
  const sourceMemory = Memory.volatile()
  const root = new FileSystem().capture(source, sourceMemory)
  const memory = Memory.volatile()
  const machine = new Machine({ machineId: "directory", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start(Bundle.capture(sourceMemory, [root]))
  assert.match(machine.context().system.text, /system words/)
  assert.equal(memory.get(root)?.parents.length, 2)
})
