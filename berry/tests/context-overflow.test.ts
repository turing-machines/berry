import assert from "node:assert/strict"
import test from "node:test"
import OpenAI from "openai"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { ResponsesError } from "../adapters/models/responses/responses-codec.ts"
import { contextOverflow, retried } from "../adapters/models/retry.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { ContextOverflow, type Context, type Generation } from "../model.ts"
import { SummaryCompaction } from "../processor/compaction.ts"
import { isObservation } from "../processor/compile.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"

// Stan staging trace 2026-09-23: a task's window grew to 296 602 input tokens under a catalog context of 1 048 576; the
// router refused it with HTTP 400, the gateway named it provider_outcome_unknown, and the task died at step 150.

const quiet = { warn: () => {} }
const apiError = (status: number, body: Record<string, unknown>): InstanceType<typeof OpenAI.APIError> => OpenAI.APIError.generate(status, { error: body }, undefined, new Headers())

test("one reader names a refusal of the window's size on every road, with the input it says fits", () => {
  const gateway = contextOverflow(apiError(400, { code: "context_overflow", type: "inference_error", message: "context_overflow", retryable: false }))
  assert.ok(gateway instanceof ContextOverflow && gateway.window === undefined, "the Cloud's code alone: the window is the machine's to bound")
  const routed = contextOverflow(apiError(400, { code: 400, message: "This endpoint's maximum context length is 524288 tokens. However, you requested about 558746 tokens (296602 of text input, 262144 in the output)." }))
  assert.equal(routed?.window, 262144, "the router's context less the output the request reserved")
  const prompt = contextOverflow(apiError(400, { type: "invalid_request_error", message: "prompt is too long: 300000 tokens > 200000 maximum" }))
  assert.equal(prompt?.window, 200000)
  assert.ok(contextOverflow(apiError(400, { code: "context_length_exceeded", message: "too long" })) instanceof ContextOverflow)
  assert.ok(contextOverflow(new ResponsesError("fixture/model", "context_overflow")) instanceof ContextOverflow, "the error frame that ends a stream says it the same way")
  assert.equal(contextOverflow(apiError(400, { code: "invalid_request", message: "tools[0] is malformed" })), undefined)
  assert.equal(contextOverflow(apiError(503, { message: "maximum context length is busy" })), undefined, "a transient status is the retry loop's, whatever its words")
})

test("the retry loop hands a refusal of size on as ContextOverflow and does not retry it", async () => {
  let attempts = 0
  await assert.rejects(retried(async () => { attempts += 1; throw apiError(400, { code: "context_overflow", retryable: false }) }, { maxAttempts: 4, failure: () => undefined, log: quiet }),
    (error: unknown) => error instanceof ContextOverflow && error.cause instanceof OpenAI.APIError)
  assert.equal(attempts, 1, "the same bytes meet the same refusal")
})

const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object", additionalProperties: false, properties: {} } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const systemOf = (context: Context): string => context.system.split(":")[0]!
const words = (context: Context): string => context.messages.filter(message => !isObservation(message)).flatMap(message => message.content.map(part => part.kind === "text" ? part.text : "")).join("\n")
const ongoing = (text: string, input: number): Generation => ({ items: [{ kind: "text", text }, { kind: "call", tool: "store", arguments: { value: text } }], finishReason: "tool", usage: { input, output: 20 } })

test("a refused window is compacted and the generation runs again, and the program is measured against what fit from then on", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const traces: MachineTrace[] = []
  let parent = 0, summaries = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 4096, contextBytes: 10_000_000, contextTokens: () => 1_000_000, contextPressure: 0.75,
    compactors: () => [new SummaryCompaction(compact)], observe: event => { traces.push(event as MachineTrace) },
    model: () => ({ generate: async context => {
      if (systemOf(context) === "compact") { summaries += 1; return ScriptedModel.say("note of the work so far") }
      parent += 1
      if (parent === 1) return ongoing("first step", 1000)
      if (parent === 2) throw new ContextOverflow("the model provider refused the request: its input does not fit the model's window")
      if (parent === 3) { assert.match(words(context), /note of the work so far/, "the retried generation reads the compacted window"); return ongoing("after the note", 800) }
      return ScriptedModel.say("done")
    } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "start" }])
  await machine.run(12)
  assert.equal(machine.status, "terminal", "the frame lived through the refusal")
  assert.equal(summaries >= 1, true, "the refusal was answered by the compaction at the wall")
  const refused = traces.find(event => event.kind === "machine.model.failed")
  assert.ok(refused?.kind === "machine.model.failed")
  assert.deepEqual(refused.overflow, { window: 1000, compacted: true }, "the window narrows to the last input the provider took")
  // Measured against the narrowed window of 1000, the next step's 820 tokens press at 0.82 and compact again before
  // the provider could refuse; against the catalog's 1 000 000 they would read 0.00082 and grow on to the next refusal.
  assert.equal(summaries, 2, "pressure is read against the window the provider proved")
})

test("a window that no compaction makes fit ends the frame after the bounded retries, never in a loop", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  let refusals = 0
  const traces: MachineTrace[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 4096, contextBytes: 10_000_000, contextTokens: () => 1_000_000, contextPressure: 0.75,
    compactors: () => [new SummaryCompaction(compact)], observe: event => { traces.push(event as MachineTrace) },
    model: () => ({ generate: async context => {
      if (systemOf(context) === "compact") return ScriptedModel.say("note")
      refusals += 1
      throw new ContextOverflow("the model provider refused the request: its input does not fit the model's window", 10)
    } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "start" }])
  const ended = await machine.run(20).then(() => undefined, (error: unknown) => error)
  assert.ok(refusals <= 4, `the refusals are bounded (${refusals})`)
  const failures = traces.filter(event => event.kind === "machine.model.failed")
  assert.equal(failures.length, refusals)
  const last = failures.at(-1)
  assert.ok(last?.kind === "machine.model.failed" && last.overflow?.compacted !== true, "the last refusal found nothing more to compact and ended the frame")
  assert.ok(ended instanceof Error || machine.status !== "ready", "the frame did not go on generating")
})
