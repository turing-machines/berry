import { countValues } from "../utils/collections.ts"
import { errorMessage } from "../utils/errors.cjs"
import { decodeJson, jsonObject } from "../utils/json.ts"
import assert from "node:assert/strict"
import type { Machine, MachineTrace } from "../machine.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { decodeContent, isInvocation, readEvent, requestId } from "../processor/record.ts"
import { line } from "../processor/registers.ts"


/** Acceptance depends on the final graph value and machine laws, not a model's path. */
export const checkWorkflow = (memory: Memory, machine: Machine, sessid: Address, trace: readonly (MachineTrace | ProcessorTrace)[]) => {
  type Group = "mechanics" | "completion" | "artifact"
  const checks: Record<string, Readonly<{ group: Group; ok: boolean; error?: string }>> = {}
  const check = (name: string, group: Group, run: () => void): void => {
    try { run(); checks[name] = { group, ok: true } } catch (error) {
      checks[name] = { group, ok: false, error: errorMessage(error) }
    }
  }
  let finalText: string | undefined
  check("computationIdentity", "mechanics", () => {
    assert.equal(machine.registers.sessid.toString(), sessid.toString())
  })
  check("terminal", "completion", () => {
    assert.equal(machine.status, "terminal")
    const terminal = readEvent(memory, machine.head)
    assert.equal(terminal.kind, "return")
    if (terminal.kind === "return") finalText = decodeContent(memory.get(terminal.value)!).flatMap((item) => item.kind === "text" ? [item.text] : []).join("\n")
  })
  let expected: string[] = []
  let actual: string[] = []
  check("resultCorrespondence", "mechanics", () => {
    const events = machine.trace().events
    expected = events.flatMap(({ address, event }) => event.kind === "output" ? event.items.filter(isInvocation).map((_, slot) => requestId(address, slot)) : [])
    actual = events.flatMap(({ event }) => event.kind === "result" ? [requestId(event.request, event.slot)] : [])
    assert.equal(new Set(actual).size, actual.length, "a result must land at most once per invocation")
    const requested = new Set(expected)
    for (const id of actual) assert.ok(requested.has(id), `result has no invocation: ${id}`)
  })
  // Cancellation can leave requested work unresolved without duplicating or
  // misbinding any delivered result. Completion is still required for acceptance.
  check("resultsExactlyOnce", "completion", () => {
    assert.deepEqual(actual.sort(), expected.sort())
  })
  let artifact: string | undefined
  check("artifact", "artifact", () => {
    const rootRequests = new Set(line(memory, machine.head).map(({ address }) => address.toString()))
    const results = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.result" }> => event.kind === "processor.result" && rootRequests.has(event.request))
    artifact = results.filter((event) => event.name === "store").at(-1)?.value
    const block = memory.get(Address.parse(artifact ?? ""))
    assert.ok(block !== undefined)
    const value = jsonObject(decodeJson(block.data()), "workflow artifact")
    assert.equal(value.label, "WORKFLOW_ARTIFACT")
    assert.equal(block.edges.length, 3)
    for (const edge of block.edges) assert.ok(memory.get(edge) !== undefined)
    // A later failed retry cannot invalidate an earlier successful result the
    // artifact actually selected. Require one delivered success for each stage.
    const selected = new Set<string>()
    for (const [name, expectedText] of [["alpha_worker", "ALPHA_COMPLETE"], ["beta_worker", "BETA_COMPLETE"], ["reducer", "REDUCER_COMPLETE"]] as const) {
      const returned = results.filter(event => event.name === name && block.edges.some(edge => edge.toString() === event.value))
      const successful = returned.filter(event => decodeContent(memory.get(Address.parse(event.value))!).flatMap(item => item.kind === "text" ? [item.text] : []).join("\n") === expectedText)
      assert.ok(successful.length > 0, `artifact must reference a successful ${name} result delivered to the root`)
      for (const event of successful) selected.add(event.value)
    }
    assert.deepEqual(block.edges.map(String).sort(), [...selected].sort(), "artifact must reference exactly the three selected stage results")
  })

  // Alternate batching, retries and wording are measurements, never acceptance gates.
  const invocations = countValues(trace.flatMap((event) => event.kind === "processor.output" ? event.invocations.map((invocation) => invocation.name) : []))
  const forks = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.fork" }> => event.kind === "processor.fork")
  const fanouts = Object.values(countValues(forks.map((event) => event.request))).filter((calls) => calls > 1).sort((a, b) => a - b)
  const maxDepth = Math.max(0, ...forks.map((event) => line(memory, Address.parse(event.frame)).filter(({ event: held }) => held.kind === "frame").length))
  const signals = {
    rejections: trace.filter((event) => event.kind === "processor.rejection").length,
    executorFailures: trace.filter((event) => event.kind === "machine.invocation.failure").length,
    outputLimits: trace.filter((event) => event.kind === "machine.model.end" && event.finishReason === "limit").length,
    faults: trace.filter((event) => event.kind.endsWith(".fault")).length,
    exactResponse: finalText === "WORKFLOW_COMPLETE",
  }
  const passed = (group: Group): boolean => Object.values(checks).filter((check) => check.group === group).every((check) => check.ok)
  const delivered = new Set(actual)
  return {
    ok: Object.values(checks).every((check) => check.ok),
    mechanicsOk: passed("mechanics"), completionOk: passed("completion"), artifactOk: passed("artifact"),
    settlement: { requested: expected.length, delivered: actual.length, pending: expected.filter(id => !delivered.has(id)) },
    checks, signals, invocations, fanouts, maxDepth, artifact, finalText: finalText?.slice(0, 1_024),
  }
}
