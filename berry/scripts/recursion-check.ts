import { decodeUtf8 } from "../utils/utf8.ts"
import { errorMessage } from "../utils/errors.cjs"
import { parseJson } from "../utils/parse-json.cjs"
import assert from "node:assert/strict"
import type { Machine, MachineTrace } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { decodeContent, invocationAt, isInvocation, readEvent, requestId } from "../processor/record.ts"
import { contextInvocation, line, registers } from "../processor/registers.ts"
import { evalValue } from "./eval-value.ts"

/** Check the returned value independently of wording; require evidence that recursion was exercised. */
export const checkRecursion = (memory: Memory, machine: Machine, sessid: Address, trace: readonly (MachineTrace | ProcessorTrace)[], n: number) => {
  const checks: Record<string, Readonly<{ ok: boolean; error?: string }>> = {}
  const check = (name: string, run: () => void): void => {
    try { run(); checks[name] = { ok: true } } catch (error) {
      checks[name] = { ok: false, error: errorMessage(error) }
    }
  }
  const events = machine.trace().events
  let expected = 1
  for (let factor = 2; factor <= n; factor += 1) expected *= factor
  let value: unknown
  let artifact: string | undefined
  let finalText: string | undefined
  check("terminal", () => {
    assert.equal(machine.status, "terminal")
    assert.ok(machine.registers.sessid.equals(sessid))
  })
  check("factorial", () => {
    const terminal = readEvent(memory, machine.head)
    assert.equal(terminal.kind, "return")
    if (terminal.kind !== "return") return
    artifact = terminal.value.toString()
    const block = memory.get(terminal.value)
    assert.ok(block !== undefined)
    finalText = decodeContent(block).flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n")
    value = evalValue(memory, terminal.value)
    if (typeof value === "string" && value.trim() !== "") value = Number(value)
    assert.equal(value, expected)
  })
  check("resultsExactlyOnce", () => {
    const requests = events.flatMap(({ address, event }) => event.kind === "output" ? event.items.filter(isInvocation).map((_, slot) => requestId(address, slot)) : [])
    const results = events.flatMap(({ event }) => event.kind === "result" ? [requestId(event.request, event.slot)] : [])
    assert.deepEqual(results.sort(), requests.sort())
  })
  const frames = events.flatMap(({ address, event }) => {
    if (event.kind !== "frame") return []
    const child = invocationAt(memory, event.request, event.slot)
    const caller = contextInvocation(memory, registers(memory, line(memory, event.request)))
    const argument = memory.get(child.argument)
    assert.ok(argument !== undefined)
    return [{ frame: address.toString(), target: child.tool.toString(), recursive: child.tool.equals(caller.target), depth: line(memory, address).filter(({ event }) => event.kind === "frame").length, argument: parseJson(decodeUtf8(argument.data(), false)) as unknown }]
  })
  check("recursionExercised", () => {
    assert.ok(n === 0 || frames.some((frame) => frame.recursive), "correct arithmetic alone does not exercise recursive invocation")
  })
  return {
    ok: Object.values(checks).every((check) => check.ok), checks, n, expected, value, artifact, finalText,
    recursiveCalls: frames.filter((frame) => frame.recursive).length,
    maxDepth: Math.max(0, ...frames.map((frame) => frame.depth)), frames,
    signals: {
      rejections: trace.filter((event) => event.kind === "processor.rejection").length,
      executorFailures: trace.filter((event) => event.kind === "machine.invocation.failure").length,
      outputLimits: trace.filter((event) => event.kind === "machine.model.end" && event.finishReason === "limit").length,
    },
  }
}
