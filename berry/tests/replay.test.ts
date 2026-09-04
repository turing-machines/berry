import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { exportBundle } from "../memory/bundle.ts"
import { appendEvent } from "../processor/record.ts"
import { line, registers } from "../processor/registers.ts"

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const fixture = JSON.parse(readFileSync(new URL("../spec/kit/replay.json", import.meta.url), "utf8")) as Readonly<{
  addresses: Readonly<Record<string, string>>
  bundle: string
}>

test("execution replay has pinned addresses, registers, and Bundle bytes", () => {
  const memory = volatileMemory()
  const root = memory.append(bytes("root"), [])
  const child = memory.append(bytes("child"), [])
  const argument = memory.append(bytes("argument"), [])
  const origin = appendEvent(memory, { kind: "origin", target: root, argument })
  const request = appendEvent(memory, { kind: "output", predecessor: origin, items: [{ kind: "call", target: child, base: "head", argument }], finishReason: "tool" })
  const frame = appendEvent(memory, { kind: "frame", request, slot: 0 })
  const selected = appendEvent(memory, { kind: "selection", predecessor: request, head: frame })
  const returned = appendEvent(memory, { kind: "output", predecessor: frame, items: [{ kind: "text", text: "child:done" }], finishReason: "stop" })
  const advanced = appendEvent(memory, { kind: "selection", predecessor: selected, head: returned })
  const result = appendEvent(memory, { kind: "result", predecessor: advanced, request, slot: 0, value: returned })
  const final = appendEvent(memory, { kind: "output", predecessor: result, items: [{ kind: "text", text: "root:done" }], finishReason: "stop" })
  const addresses = { root, child, argument, origin, request, frame, selected, returned, advanced, result, final }

  assert.deepEqual(Object.fromEntries(Object.entries(addresses).map(([name, address]) => [name, address.toString()])), fixture.addresses)
  assert.equal(Buffer.from(exportBundle(memory, final)).toString("hex"), fixture.bundle)
  assert.deepEqual(registers(memory, line(memory, final)), { head: final, base: origin, tag: origin })
  assert.deepEqual(registers(memory, line(memory, returned)), { head: returned, base: frame, tag: origin, frame })
})
