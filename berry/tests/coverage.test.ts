import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Tool } from "../processor/invocation.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { reference } from "../processor/references.ts"
import { FileTools, type Files, type FileValue } from "../world/files.ts"

/** The tool list is the surface: the descriptor holds the world's tools the test calls, each by the address of its definition. */
const descriptor = (memory: Memory, name: string, held: readonly Tool[]): Address => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...held.map((tool) => toolDefinitionAddress(memory, tool.definition))])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex((edge) => edge.equals(system))), edges)
}
const probe: Tool = Object.freeze({ definition: { name: "probe", description: "a world tool whose receipt the test writes", parameters: { type: "object" } }, execute: () => Promise.reject(new Error("the test lands the result itself")) })
const sample = (memory: Memory): Address => appendValue(memory, { run: { start: "run", modelSteps: { admitted: 1, limit: 10, remaining: 9, shared: true } }, computation: { request: "r", modelSteps: { admitted: 1 } }, currentGenerationIncluded: true, context: { projectionBytes: 1, limitBytes: 100, observationIncluded: false } })
const account = (processor: Processor, head: Address): string | undefined => {
  const observation = processor.compile(head).messages.at(-1)!
  return observation.content.map((part) => part.kind === "text" ? part.text : "").find((text) => text.startsWith("**Shown in part"))
}
const land = (processor: Processor, head: Address, tool: string, args: Record<string, unknown>, value: Address): Address => {
  const called = processor.step(processor.state(head), ScriptedModel.call(tool, args as never))
  const pending = processor.state(called)
  assert.equal(pending.status, "waiting", `${tool} runs`)
  return pending.status === "waiting" ? processor.result(called, pending.tools[0]!.request, pending.tools[0]!.slot, value) : called
}

test("presentation coverage retains incomplete streams until their actual bytes have been offered", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 1_000_000, tools: [probe] })
  const origin = processor.origin(descriptor(memory, "root", [probe]), appendValue(memory, {}))
  const big = memory.append(new TextEncoder().encode("line\n".repeat(4000)), [])
  const receipt = appendValue(memory, { ok: true, exitCode: 0, stdout: { address: reference(big), bytes: 20000, shown: "the first 1024 characters of 20000 bytes", head: "line\n".repeat(205).slice(0, 1024) }, stderr: "" })
  const shown = processor.observation(land(processor, origin, "probe", {}, receipt), sample(memory))
  // The window speaks short: the account spells the address as the window does.
  assert.match(account(processor, shown) ?? "", /^\*\*Shown in part\.\*\* sha256:[0-9a-f]{12} \(20000 bytes; the first 1024 characters shown; load \{from\} reads on\)\.$/)
  const after = processor.observation(land(processor, shown, "load", { from: reference(big), start_line: 1, end_line: 20 }, big), sample(memory))
  assert.ok(account(processor, after), "a partial load does not establish whole-stream coverage")
  const whole = processor.observation(land(processor, after, "load", { from: reference(big) }, big), sample(memory))
  assert.equal(account(processor, whole), undefined)
})

test("coverage never combines different file versions with equal line counts", () => {
  const memory = volatileMemory()
  const fileTools = new FileTools({ read: () => undefined, write: () => undefined }, { bytes: 10000, entries: 10, depth: 2 }).tools
  const processor = new Processor(memory, { resultBytes: 10000, tools: fileTools })
  const origin = processor.origin(descriptor(memory, "root", fileTools), appendValue(memory, {}))
  const a = memory.append(new TextEncoder().encode("a\nb\nc\nd\n"), [])
  const b = memory.append(new TextEncoder().encode("w\nx\ny\nz\n"), [])
  const first = land(processor, origin, "read_file", { path: "x", start_line: 1, end_line: 2 }, a)
  const second = processor.observation(land(processor, first, "read_file", { path: "x", start_line: 3, end_line: 4 }, b), sample(memory))
  assert.match(account(processor, second) ?? "", /lines 3:4 shown/)
})

test("presentation coverage: a file read in windows is named with the union of its windows until they cover it", () => {
  const memory = volatileMemory()
  const text = Array.from({ length: 541 }, (_, at) => `line ${at + 1}`).join("\n") + "\n"
  const bytes = new TextEncoder().encode(text)
  const files: Files = { read: (path) => path === "a.txt" ? { kind: "file", size: bytes.length, read: () => bytes } satisfies FileValue : undefined, write: () => undefined }
  const fileTools = new FileTools(files, { bytes: 1_000_000, entries: 1_000, depth: 32 }).tools
  const processor = new Processor(memory, { resultBytes: 1_000_000, tools: fileTools })
  const origin = processor.origin(descriptor(memory, "root", fileTools), appendValue(memory, {}))
  const file = memory.append(bytes, [])
  const first = processor.observation(land(processor, origin, "read_file", { path: "a.txt", start_line: 1 }, file), sample(memory))
  assert.equal(account(processor, first), `**Shown in part.** a.txt (541 lines; lines 1:200 shown; read_file {"path":"a.txt","start_line":201} reads on).`)
  const second = processor.observation(land(processor, first, "read_file", { path: "a.txt", start_line: 190, end_line: 400 }, file), sample(memory))
  assert.equal(account(processor, second), `**Shown in part.** a.txt (541 lines; lines 1:400 shown; read_file {"path":"a.txt","start_line":401} reads on).`, "overlapping windows merge")
  const whole = processor.observation(land(processor, second, "read_file", { path: "a.txt", start_line: 401, end_line: 600 }, file), sample(memory))
  assert.equal(account(processor, whole), undefined, "the windows cover the file: nothing is shown in part")
})
