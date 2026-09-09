import assert from "node:assert/strict"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import type { Machine, MachineObserver } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { Processor } from "../processor/processor.ts"
import { computationStart, contextInvocation, line } from "../processor/registers.ts"
import { decodeContent, invocationAt, isInvocation, isOutputContent, readEvent, requestId } from "../processor/record.ts"
import { decodeJson, isJsonObject, jsonObject, jsonText, type Json } from "../utils/json.ts"
import { errorMessage } from "../utils/errors.cjs"
import { expectedTotal, planDepth, planSize, type DeepScenario, type Plan } from "./deep-workload.ts"
import { shortSpellings, shortened } from "../processor/references.ts"
import { resultMessages, speechValue } from "./eval-value.ts"
import { responsesInput } from "../adapters/responses-codec.ts"

export const readObject = (memory: Memory, value: Address | string): Readonly<Record<string, Json>> => {
  const address = typeof value === "string" ? Address.parse(value.replace(/^sha256:/, "")) : value
  return jsonObject(decodeJson(memory.get(address)!.data()), "evaluation value")
}

// A single-edge envelope still delivers the artifact. Follow actual graph edges,
// not printed addresses or special wrapper keywords, and report the extra layers.
export const readArtifact = (memory: Memory, address: Address | string) => {
  const current = typeof address === "string" ? Address.parse(address.replace(/^sha256:/, "")) : address
  let block = memory.get(current)!
  let value = speechValue(decodeJson(block.data()))
  for (let envelopes = 0; envelopes <= 8; envelopes += 1) {
    if (isJsonObject(value) && value.id !== undefined) return { block, value, envelopes }
    const fields = isJsonObject(value) ? Object.values(value) : []
    const objects = fields.filter(isJsonObject)
    if (objects.length === 1 && fields.every(field => !Array.isArray(field))) { value = objects[0]!; continue }
    const handoff = typeof value === "string" ? block.edges.find(edge => `sha256:${edge}` === value) : undefined
    if (handoff !== undefined) {
      block = memory.get(handoff)!
      value = speechValue(decodeJson(block.data()))
      continue
    }
    if (block.edges.length !== 1) throw new Error("result has no unambiguous artifact")
    block = memory.get(block.edges[0]!)!
    value = speechValue(decodeJson(block.data()))
  }
  throw new Error("artifact envelope exceeds eight layers")
}

// Task-level equivalence, as in the existing fanout oracle. No Block is rewritten.
const resultList = (value: Json | undefined): readonly Json[] => {
  let held = value
  for (let layer = 0; layer < 8 && isJsonObject(held) && Object.hasOwn(held, "item"); layer += 1) held = held.item
  if (held === undefined || held === null || held === "") return []
  if (typeof held === "string" && /^sha256:[0-9a-f]{64}$/.test(held)) return [held]
  assert.ok(Array.isArray(held), "children must express an ordered list")
  return held
}
const resultNumber = (value: Json | undefined): number => {
  assert.ok(typeof value === "number" || typeof value === "string" && value.trim() !== "", "total must express a number")
  const number = Number(value)
  assert.ok(Number.isFinite(number), "total must be finite")
  return number
}

/** Checks standing graph and protocol laws independently of task success. */
export const checkDeepIntegrity = (memory: Memory, machine: Machine, trace: readonly Parameters<MachineObserver>[0][]) => {
  const bundle = machine.export()
  const restored = volatileMemory()
  const head = importBundle(restored, bundle)
  assert.equal(head.toString(), machine.head.toString())
  assert.deepEqual(exportBundle(restored, head), bundle, "Bundle round-trip must preserve every byte")
  const processor = new Processor(memory, { resultBytes: 1_000_000 })
  const cold = new Processor(restored, { resultBytes: 1_000_000 })
  assert.deepEqual(cold.registers(head), machine.registers)
  assert.equal(cold.status(head), machine.status)
  assert.deepEqual(cold.compile(head), machine.compile())
  const events = machine.trace().events
  assert.deepEqual(cold.trace(head), machine.trace())
  const requested = new Map(events.flatMap(({ address, event }) => event.kind === "output"
    ? event.items.filter(isInvocation).map((invocation, slot) => [requestId(address, slot), invocation] as const) : []))
  const results = new Map<string, Address>()
  for (const { event } of events) if (event.kind === "result") {
    const id = requestId(event.request, event.slot)
    assert.ok(requested.has(id), "a result must belong to a recorded invocation")
    assert.ok(!results.has(id), "one result per invocation identity")
    results.set(id, event.value)
  }
  if (machine.status === "terminal") assert.equal(results.size, requested.size, "terminal root cannot leave unresolved invocations")
  for (const { address, event } of events) if (event.kind === "return") {
    const base = line(memory, address, undefined, "computation")[0]?.event
    if (base?.kind === "frame" && processor.status(address) === "terminal") {
      const result = results.get(requestId(base.request, base.slot))
      if (result !== undefined || machine.status === "terminal") assert.ok(result?.equals(event.value), "child result must arrive without rewriting")
    }
  }
  let decisions = 0
  for (const event of trace) if (event.kind === "machine.model") {
    const at = Address.parse(event.head)
    const state = processor.state(at)
    assert.equal(state.status, "ready", "Model may run with open children, but not unresolved connected tools")
    const compiled = processor.compile(at)
    assert.deepEqual(cold.compile(at), compiled, "all decision contexts must reconstruct from the root Bundle")
    const own = line(memory, at, undefined, "computation")
    assert.ok(computationStart(state.registers).equals(own[0]!.address), "context must start at this computation's origin or frame")
    assert.ok(state.registers.tag.equals(machine.registers.tag), "nested calls preserve the root tag")
    // The window speaks short: the record keeps whole addresses; the window spells the visible ones short.
    const spellings = shortSpellings(compiled.addresses)
    const assistantContent = own.flatMap(({ event }) => event.kind === "output" ? [event.items.filter(isOutputContent)] : event.kind === "return" ? [decodeContent(memory.get(event.value)!)] : [])
    assert.deepEqual(compiled.messages.flatMap(message => message.role === "assistant" ? [message.content.map(part => part.kind === "text" ? part : { kind: "data", address: part.address, mediaType: part.mediaType })] : []),
      assistantContent.map(content => content.map(part => part.kind === "text" ? { kind: "text", text: shortened(spellings, part.text) } : { kind: "data", address: part.address.toString(), mediaType: part.mediaType })),
      "assistant speech and media belong only to this computation, never its descendants")
    const expectedCalls = own.flatMap(({ address, event }) => event.kind === "output"
      ? event.items.filter(isInvocation).map((_, slot) => requestId(address, slot)) : [])
    const projectedCalls = compiled.messages.flatMap(message => message.role === "assistant" ? message.calls?.map(call => call.id) ?? [] : [])
    assert.deepEqual(projectedCalls, expectedCalls, "child and sibling calls must not leak into this computation")
    const expectedResults = own.flatMap(({ event }) => event.kind === "result" ? [requestId(event.request, event.slot)] : [])
    assert.deepEqual(resultMessages(compiled).map(message => message.call).sort(), [...expectedResults].sort(), "all actual results retain their identity, separately from launch receipts")
    const expectedCompletions = expectedResults.filter(id => resultMessages(compiled).some(message => message.role === "user" && message.call === id))
    assert.deepEqual(resultMessages(compiled).filter(message => message.role === "user").map(message => message.call), expectedCompletions, "completion delivery retains arrival order")
    assert.deepEqual([...projectedCalls].sort(), compiled.messages.flatMap(message => message.role === "tool" ? [message.call] : []).sort(), "each decision has exactly one native receipt per call")
    assert.doesNotThrow(() => responsesInput(compiled))
    const invoked = contextInvocation(memory, state.registers)
    assert.equal(compiled.request, invoked.request)
    const first = compiled.messages.find(message => message.role === "user")?.content[0]
    assert.ok(first?.kind === "text")
    assert.equal(first.text, shortened(spellings, `Execute this invocation using your instructions.\n\nArgument: ${jsonText(decodeJson(memory.get(invoked.argument)!.data()))}\nArgument address: sha256:${invoked.argument}`), "first user message must carry this invocation's exact argument, spelled as the window speaks")
    const ownContinuations = own.flatMap(({ event }) => (event.kind === "output" || event.kind === "return") && event.continuation !== undefined ? [event.continuation.address.toString()] : [])
    assert.deepEqual(compiled.messages.flatMap(message => message.role === "assistant" && message.continuation !== undefined ? [message.continuation.address] : []), ownContinuations)
    decisions += 1
  }
  return { decisions, invocations: requested.size, results: results.size, bundleBytes: bundle.length }
}

export const checkDeep = (memory: Memory, machine: Machine, trace: readonly Parameters<MachineObserver>[0][], scenario: DeepScenario) => {
  const errors: Record<string, string> = {}
  const check = <T>(name: string, action: () => T): T | undefined => {
    try { return action() } catch (error) { errors[name] = errorMessage(error); return undefined }
  }
  const integrity = check("integrity", () => checkDeepIntegrity(memory, machine, trace))
  const terminal = readEvent(memory, machine.head)
  const returns = new Map(machine.trace().events.flatMap(({ address, event }) => {
    if (event.kind !== "return") return []
    const frame = line(memory, address, undefined, "computation")[0]?.event
    return frame?.kind === "frame" ? [[requestId(frame.request, frame.slot), address] as const] : []
  }))
  const batchDeviations: string[] = []
  const orderDeviations: string[] = []
  let final: Readonly<Record<string, Json>> | undefined
  const answer = check("answer", () => {
    assert.equal(machine.status, "terminal")
    assert.ok(terminal.kind === "return")
    const { value } = readArtifact(memory, terminal.value)
    final = value
    assert.equal(resultNumber(value.total), expectedTotal(scenario.plan))
    return value
  })
  const artifact = check("artifact", () => {
    assert.ok(terminal.kind === "return")
    const inspect = (plan: Plan, address: string, computation: Address, incoming = 0, previous?: string): number => {
      const { value, block } = readArtifact(memory, address)
      assert.equal(value.id, plan.id)
      assert.equal(resultNumber(value.total), expectedTotal(plan, incoming), `${plan.id}: incorrect total`)
      assert.equal(value.previous, previous, `${plan.id}: previous result reference`)
      const children = resultList(value.children)
      assert.equal(children.length, plan.children.length, `${plan.id}: missing or extra artifacts`)
      let carry = incoming
      let previousResult = previous
      let previousDelivery: Address | undefined
      const landed = line(memory, computation, undefined, "computation").flatMap(({ event }) => event.kind === "result" ? [event] : [])
      const consumed = new Set<string>()
      const positions = new Set<number>()
      const batches = new Set<string>()
      const delivers = (address: Address, result: string): boolean => {
        if (`sha256:${address}` === result) return true
        try {
          const delivered = readArtifact(memory, address)
          const selected = readArtifact(memory, result)
          if (delivered.block.address.equals(selected.block.address)) return true
          // A direct stored copy of this result is a handoff; a descendant is not.
          if (!delivered.block.edges.some(edge => `sha256:${edge}` === result)) return false
          return delivered.value.id === selected.value.id
            && resultNumber(delivered.value.total) === resultNumber(selected.value.total)
            && delivered.value.previous === selected.value.previous
            && jsonText(resultList(delivered.value.children)) === jsonText(resultList(selected.value.children))
        } catch { return false }
      }
      for (const [index, child] of plan.children.entries()) {
        const childPrevious = plan.mode === "pipeline" ? previousResult : undefined
        const candidates = plan.mode === "pipeline" ? [index] : [index, ...children.map((_, position) => position).filter(position => position !== index)]
        const matches = (result: Json) => landed.find(event => {
          if (typeof result !== "string" || !/^sha256:[0-9a-f]{64}$/.test(result)) return false
          const id = requestId(event.request, event.slot)
          if (consumed.has(id) || !returns.has(id)) return false
          const args = readObject(memory, invocationAt(memory, event.request, event.slot).argument)
          if (typeof args.task !== "string" || readObject(memory, args.task).id !== child.id) return false
          if (previousDelivery === undefined ? args.previous !== childPrevious : typeof args.previous !== "string" || !delivers(previousDelivery, args.previous)) return false
          return delivers(event.value, result)
        })
        const position = candidates.find(position => !positions.has(position) && matches(children[position]!) !== undefined)
        assert.ok(position !== undefined, `${plan.id} → ${child.id}: artifact must come from this parent's matching child invocation`)
        const result = children[position] as string
        const delivered = matches(result)
        assert.ok(delivered !== undefined, `${plan.id} → ${child.id}: artifact must come from this parent's matching child invocation`)
        positions.add(position)
        if (position !== index) orderDeviations.push(`${plan.id}: ${child.id} at ${position}, requested ${index}`)
        const id = requestId(delivered.request, delivered.slot)
        consumed.add(id)
        batches.add(delivered.request.toString())
        const args = readObject(memory, invocationAt(memory, delivered.request, delivered.slot).argument)
        const held = inspect(child, result, returns.get(id)!, plan.mode === "pipeline" ? carry : 0, args.previous as string | undefined)
        if (plan.mode === "pipeline") { carry = held; previousResult = result; previousDelivery = delivered.value }
      }
      if (plan.mode !== "pipeline" && batches.size > 1) batchDeviations.push(plan.id)
      // Field order and scalar notation are not judged; real reference edges are.
      const expectedEdges = [...new Set([...children as string[], ...(previous === undefined ? [] : [previous])])].map(value => value.slice(7)).sort()
      for (const edge of expectedEdges) assert.ok(block.edges.some(held => held.toString() === edge), `${plan.id}: missing physical edge for a declared result reference`)
      return resultNumber(value.total)
    }
    return inspect(scenario.plan, `sha256:${terminal.value}`, machine.head)
  })
  const frames = machine.trace().events.filter(({ event }) => event.kind === "frame")
  const counts: Record<string, number> = {}
  let depth = 0
  for (const { address, event } of frames) if (event.kind === "frame") {
    depth = Math.max(depth, line(memory, address).filter(({ event }) => event.kind === "frame").length)
    const invocation = invocationAt(memory, event.request, event.slot)
    check(`frame:${requestId(event.request, event.slot)}`, () => {
      const args = readObject(memory, invocation.argument)
      assert.equal(typeof args.task, "string", "child must receive its task reference")
      const task = readObject(memory, args.task as string)
      const id = String(task.id)
      counts[id] = (counts[id] ?? 0) + 1
    })
  }
  const coverage = check("coverage", () => {
    const required: Record<string, number> = {}
    const visit = (plan: Plan): void => { required[plan.id] = (required[plan.id] ?? 0) + 1; plan.children.forEach(visit) }
    scenario.plan.children.forEach(visit)
    for (const [id, count] of Object.entries(required)) assert.ok((counts[id] ?? 0) >= count, `${id}: expected at least ${count} invocation(s), saw ${counts[id] ?? 0}`)
    assert.ok(depth >= planDepth(scenario.plan), "actual invocation depth must exercise the intended program")
    return { expectedFrames: planSize(scenario.plan) - 1, actualFrames: frames.length, repeatedFrames: frames.length - planSize(scenario.plan) + 1 }
  })
  const repeats = new Map<string, number>()
  for (const { address, event } of machine.trace().events) if (event.kind === "output") {
    const base = processorBase(memory, address)
    for (const call of event.items.filter(isInvocation)) {
      const key = `${base}:${call.tool}:${call.argument}`
      repeats.set(key, (repeats.get(key) ?? 0) + 1)
    }
  }
  return { ok: Object.keys(errors).length === 0, integrityOk: integrity !== undefined, answerOk: answer !== undefined,
    artifactOk: artifact !== undefined, coverageOk: coverage !== undefined, errors, integrity, coverage,
    expectedTotal: expectedTotal(scenario.plan), final, expectedDepth: planDepth(scenario.plan), maxDepth: depth, framesByTask: counts,
    artifactEnvelopes: terminal.kind === "return" && final !== undefined ? readArtifact(memory, terminal.value).envelopes : undefined,
    parallelBatchesOk: artifact !== undefined && batchDeviations.length === 0, batchDeviations,
    orderOk: artifact === undefined ? undefined : orderDeviations.length === 0, orderDeviations,
    repeatedIdenticalCalls: [...repeats.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0),
    rejections: trace.filter(event => event.kind === "processor.rejection"), failures: trace.filter(event => event.kind === "machine.invocation.failure"),
  }
}

const processorBase = (memory: Memory, address: Address): string => line(memory, address, undefined, "computation")[0]!.address.toString()
