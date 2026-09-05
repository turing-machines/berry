import assert from "node:assert/strict"
import type { Machine, MachineTrace } from "../machine.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { encodeHex } from "../processor/hex.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { isInvocation, readEvent, requestId } from "../processor/record.ts"
import { line } from "../processor/registers.ts"

const count = (values: readonly string[]): Readonly<Record<string, number>> => {
  const counts: Record<string, number> = {}
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

/** Acceptance depends on the final graph value and machine laws, not a model's path. */
export const checkWorkflow = (memory: Memory, machine: Machine, tag: Address, trace: readonly (MachineTrace | ProcessorTrace)[]) => {
  type Group = "mechanics" | "artifact"
  const checks: Record<string, Readonly<{ group: Group; ok: boolean; error?: string }>> = {}
  const check = (name: string, group: Group, run: () => void): void => {
    try { run(); checks[name] = { group, ok: true } } catch (error) {
      checks[name] = { group, ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  let finalText: string | undefined
  check("terminal", "mechanics", () => {
    assert.equal(machine.status, "terminal")
    const terminal = readEvent(memory, machine.head)
    assert.equal(terminal.kind, "return")
    assert.equal(machine.registers.tag.toString(), tag.toString())
    if (terminal.kind === "return") finalText = terminal.content.flatMap((item) => item.kind === "text" ? [item.text] : []).join("\n")
  })
  check("resultsExactlyOnce", "mechanics", () => {
    const events = machine.trace().events
    const expected = events.flatMap(({ address, event }) => event.kind === "output" ? event.items.filter(isInvocation).map((_, slot) => requestId(address, slot)) : [])
    const actual = events.flatMap(({ event }) => event.kind === "result" ? [requestId(event.request, event.slot)] : [])
    assert.deepEqual(actual.sort(), expected.sort())
  })
  let artifact: string | undefined
  check("artifact", "artifact", () => {
    const rootRequests = new Set(line(memory, machine.head).map(({ address }) => address.toString()))
    const results = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.result" }> => event.kind === "processor.result" && rootRequests.has(event.request))
    artifact = results.filter((event) => event.name === "store").at(-1)?.value
    const block = memory.get(Address.parse(artifact ?? ""))
    assert.ok(block !== undefined)
    assert.equal(encodeHex(block.data()), "574f524b464c4f575f4152544946414354")
    assert.equal(block.edges.length, 3)
    for (const edge of block.edges) assert.ok(memory.get(edge) !== undefined)
    const terminals = new Map(results.filter((event) => ["alpha_worker", "beta_worker", "reducer"].includes(event.name)).map((event) => [event.name, event.value]))
    assert.deepEqual(block.edges.map(String).sort(), [...new Set(terminals.values())].sort(), "artifact must reference the three root invocation results")
  })

  // Alternate batching, retries and wording are measurements, never acceptance gates.
  const invocations = count(trace.flatMap((event) => event.kind === "processor.output" ? event.invocations.map((invocation) => invocation.name) : []))
  const forks = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.fork" }> => event.kind === "processor.fork")
  const fanouts = Object.values(count(forks.map((event) => event.request))).filter((calls) => calls > 1).sort((a, b) => a - b)
  const maxDepth = Math.max(0, ...forks.map((event) => line(memory, Address.parse(event.frame)).filter(({ event: held }) => held.kind === "frame").length))
  const signals = {
    rejections: trace.filter((event) => event.kind === "processor.rejection").length,
    executorFailures: trace.filter((event) => event.kind === "machine.invocation.failure").length,
    outputLimits: trace.filter((event) => event.kind === "machine.model.end" && event.finishReason === "limit").length,
    faults: trace.filter((event) => event.kind.endsWith(".fault")).length,
    exactResponse: finalText === "WORKFLOW_COMPLETE",
  }
  const passed = (group: Group): boolean => Object.values(checks).filter((check) => check.group === group).every((check) => check.ok)
  return {
    ok: Object.values(checks).every((check) => check.ok),
    mechanicsOk: passed("mechanics"), artifactOk: passed("artifact"),
    checks, signals, invocations, fanouts, maxDepth, artifact, finalText: finalText?.slice(0, 1_024),
  }
}
