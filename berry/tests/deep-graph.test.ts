import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"

test("deep execution histories export and restore without depending on the host call stack", () => {
  const memory = volatileMemory()
  let head = memory.append(new Uint8Array(), [])
  for (let index = 0; index < 20_000; index++) head = memory.append(new Uint8Array(), [head])
  const bundle = exportBundle(memory, head)
  assert.equal(bundle.length, 8 + 20_000 * 40)
  const restored = volatileMemory()
  assert.ok(importBundle(restored, bundle).equals(head))
  assert.deepEqual(exportBundle(restored, head), bundle)
})
