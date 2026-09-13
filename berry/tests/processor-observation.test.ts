import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { importBundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import { encodeJson } from "../utils/json.ts"
import { Processor } from "../processor/processor.ts"
import { appendEvent } from "../processor/record.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"

test("one fold shares a wide request decoding but a later observation detects corrupted storage", () => {
  const stored = new Map<string, Uint8Array>()
  const reads = new Map<string, number>()
  const memory = new Memory({
    read: (address) => {
      const key = address.toString()
      reads.set(key, (reads.get(key) ?? 0) + 1)
      return stored.get(key)?.slice()
    },
    write: (address, bytes) => { stored.set(address.toString(), bytes.slice()) },
  })
  const bundle = compileSeed(readSource(new URL("./fixtures/fanout", import.meta.url).pathname), "main")
  const root = importBundle(memory, bundle)
  const processor = new Processor(memory, { resultBytes: 10_000 })
  const origin = processor.origin(root, memory.append(encodeJson({}), []))
  const head = processor.step(processor.state(origin), ScriptedModel.bundle(...Array.from({ length: 100 }, (_, index) => ({ tool: "worker", args: { id: `job-${index}`, n: index } }))))
  const output = processor.trace(head).events.find(({ event }) => event.kind === "output")!
  const request = output.address.toString()
  assert.ok(output.event.kind === "output")
  const call = output.event.items.find((item) => item.kind === "invoke")!
  const target = call.tool.toString()
  reads.clear()
  assert.equal(processor.status(head), "ready")
  assert.equal(reads.get(request), 1, "100 frames should share one validated request in this observation")
  assert.equal(reads.get(target), 1, "100 invocations share one descriptor validation in this observation")
  assert.equal(processor.status(head), "ready")
  assert.equal(reads.get(request), 2, "the next observation must read and verify the request again")
  assert.equal(reads.get(target), 2)
  const originalTarget = stored.get(target)!
  const corruptTarget = originalTarget.slice()
  corruptTarget[corruptTarget.length - 1] = corruptTarget[corruptTarget.length - 1]! ^ 1
  stored.set(target, corruptTarget)
  assert.throws(() => processor.state(head), /hash/)
  stored.set(target, originalTarget)
  processor.state(head)
  let resolved = head
  for (let slot = 0; slot < 100; slot++) resolved = appendEvent(memory, { kind: "result", predecessor: resolved, request: output.address, slot, value: origin })
  const corrupted = stored.get(request)!.slice()
  corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1
  stored.set(request, corrupted)
  assert.throws(() => processor.status(resolved), /hash/, "a suffix cannot erase its corrupted request from the reused prefix before validation")
  assert.throws(() => processor.state(head), /hash/)
})

test("target discovery never downgrades corrupted descriptor or system bytes into a format mismatch", () => {
  const stored = new Map<string, Uint8Array>()
  const memory = new Memory({
    read: (address) => stored.get(address.toString())?.slice(),
    write: (address, bytes) => { stored.set(address.toString(), bytes.slice()) },
  })
  const descriptor = (name: string) => {
    const system = memory.append(new TextEncoder().encode(name), [])
    return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, 0), [system])
  }
  const root = descriptor("root")
  const target = descriptor("target")
  const processor = new Processor(memory, { resultBytes: 1000 })
  const origin = processor.origin(root, appendValue(memory, { self: reference(target) }))
  const context = processor.compile(origin)
  assert.ok(context.tools.some((tool) => tool.name === "call"))
  for (const address of [target, readContextDescriptor(memory, target).system]) {
    const original = stored.get(address.toString())!
    const corrupted = original.slice()
    corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1
    stored.set(address.toString(), corrupted)
    assert.throws(() => processor.compile(origin), /hash/)
    stored.set(address.toString(), original)
    assert.deepEqual(processor.compile(origin), context)
  }
})
