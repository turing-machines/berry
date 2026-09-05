import { decodeJson, jsonObject } from "../utils/json.ts"
import assert from "node:assert/strict"
import type { Machine, MachineTrace } from "../machine.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { reference } from "../processor/invocation.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { invocationAt, isInvocation, readEvent, requestId } from "../processor/record.ts"
import { line } from "../processor/registers.ts"

export type ProcessorRequirements = Readonly<{
  batches: readonly Readonly<{ parent: readonly string[]; children: readonly string[] }>[]
  roundTrip?: string
}>

/** These scenarios exercise execution mechanics. Their final slogans are not task values. */
export const checkProcessor = (memory: Memory, machine: Machine, trace: readonly (MachineTrace | ProcessorTrace)[], requirements: ProcessorRequirements): void => {
  assert.equal(machine.status, "terminal")
  assert.equal(readEvent(memory, machine.head).kind, "return")
  const events = machine.trace().events
  const expected = events.flatMap(({ address, event }) => event.kind === "output" ? event.items.filter(isInvocation).map((_, slot) => requestId(address, slot)) : [])
  const results = events.flatMap(({ event }) => event.kind === "result" ? [event] : [])
  assert.deepEqual(results.map((event) => requestId(event.request, event.slot)).sort(), expected.sort(), "each invocation must receive exactly one result")

  const path = (head: Address): readonly string[] => line(memory, head).flatMap(({ event }) => {
    if (event.kind === "origin") return [readContextDescriptor(memory, event.target).name]
    if (event.kind === "frame") return [readContextDescriptor(memory, invocationAt(memory, event.request, event.slot).tool).name]
    return []
  })
  // A failure result alone is not evidence that a child computation returned.
  const completed = events.flatMap(({ address, event }) => {
    if (event.kind !== "return") return []
    const frame = line(memory, address).findLast(({ event }) => event.kind === "frame")?.event
    if (frame?.kind !== "frame") return []
    const result = results.find((result) => result.request.equals(frame.request) && result.slot === frame.slot)
    assert.ok(result?.value.equals(event.value), "child return must reach its caller unchanged")
    return [{ request: frame.request.toString(), path: path(address) }]
  })
  for (const { parent, children } of requirements.batches) {
    const requests = new Map<string, Set<string>>()
    for (const held of completed) {
      if (held.path.length !== parent.length + 1 || !parent.every((name, at) => name === held.path[at])) continue
      const names = requests.get(held.request) ?? new Set<string>()
      names.add(held.path.at(-1)!)
      requests.set(held.request, names)
    }
    assert.ok([...requests.values()].some((names) => children.every((name) => names.has(name))), `${parent.join(" → ")} must complete ${children.join(" + ")} in one batch`)
  }

  if (requirements.roundTrip !== undefined) {
    const rootRequests = new Set(line(memory, machine.head).map(({ address }) => address.toString()))
    const landed = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.result" }> => event.kind === "processor.result" && rootRequests.has(event.request))
    assert.ok(landed.some((store, at) => {
      if (store.name !== "store") return false
      const address = Address.parse(store.value)
      if (decodeJson(memory.get(address)!.data()) !== requirements.roundTrip) return false
      return landed.slice(at + 1).some((load) => {
        if (load.name !== "load" || load.value !== store.value) return false
        const invocation = invocationAt(memory, Address.parse(load.request), load.slot)
        return jsonObject(decodeJson(memory.get(invocation.argument)!.data()), "load arguments")["from"] === reference(address)
      })
    }), "the stored value must be loaded back successfully")
  }
}
