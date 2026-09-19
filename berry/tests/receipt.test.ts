import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Address } from "../memory/address.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { appendReceipt, observed, INLINE_BYTES } from "../world/receipt.ts"
import { decodeJson, jsonObject } from "../utils/json.ts"
import { encodeUtf8 } from "../utils/utf8.ts"

test("process receipts preserve stream edges across cold Bundle replay within one Unicode byte allowance", () => {
  const memory = volatileMemory()
  const stdout = encodeUtf8("🙂".repeat(INLINE_BYTES))
  const stderr = encodeUtf8("Ω".repeat(INLINE_BYTES))
  const root = observed(memory, "request:0", {
    state: "exited", truncated: false, delivered: { stdout: stdout.length, stderr: stderr.length },
    events: [{ kind: "stdout", bytes: stdout }, { kind: "stderr", bytes: stderr }, { kind: "exit", code: 7, signal: null }],
  })
  const restored = volatileMemory()
  assert.equal(importBundle(restored, exportBundle(memory, root)).toString(), root.toString())
  const receipt = restored.get(root)!
  assert.equal(receipt.edges.length, 2, "a printed stream address is an actual graph edge")
  const events = jsonObject(decodeJson(receipt.data()), "receipt")["events"] as Record<string, unknown>[]
  let shown = 0
  for (const [index, kind, bytes] of [[0, "stdout", stdout], [1, "stderr", stderr]] as const) {
    const stream = events[index]![kind] as { address: string; head: string }
    const address = Address.parse(stream.address.slice(7))
    assert.deepEqual(restored.get(address)!.data(), bytes)
    shown += encodeUtf8(stream.head).length
  }
  assert.ok(shown <= INLINE_BYTES)
  assert.deepEqual(events[2], { exit: { code: 7, signal: null } })
})

test("outside stream text cannot invent or borrow graph authority", () => {
  const memory = volatileMemory()
  const held = memory.append(encodeUtf8("private value"), [])
  const literal = `sha256:${held}\nsha256:${"a".repeat(64)}\n`
  const receipt = appendReceipt(memory, stream => ({ stdout: stream(encodeUtf8(literal)) }))
  assert.deepEqual(memory.get(receipt)!.edges, [])
  assert.equal(jsonObject(decodeJson(memory.get(receipt)!.data()), "receipt")["stdout"], literal)
  const restored = volatileMemory()
  importBundle(restored, exportBundle(memory, receipt))
  assert.equal(restored.get(held), undefined)
})
