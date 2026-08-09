import { test } from "node:test"
import assert from "node:assert/strict"
import { blockIdFromText } from "../../core/codec.ts"
import { headNameFrom, toolNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { admitCalls } from "../../machine/admission.ts"
import { machineProvenance } from "../../machine/types.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { ProcessManager } from "../../machine/process-manager.ts"
import type { SystoolContract } from "../../aci/contract.ts"

/**
 * A degenerate pass is metered, not obeyed. The live tape: one output
 * carried 206 identical empty `sys_exec` calls; each minted a call block
 * and a fault block, so 412 blocks of zero information landed on the
 * eternal record and stood in every later window.
 */
const TIP = blockIdFromText(`sha256:${"a".repeat(64)}`)

const context = () => {
  const table = new SystoolTable({ computer: true })
  const entries = new Map(
    table.contracts().map((contract: SystoolContract) => [contract.name, { kind: "sys" as const, contract }]),
  )
  return {
    view: { addBlock: () => {}, getBlock: async () => undefined } as never,
    head: headNameFrom("main"),
    capabilities: { computer: true },
    processes: new ProcessManager(undefined),
    table,
    entries,
    assistant: undefined,
    provenance: machineProvenance("test"),
  }
}

const faultOf = (block: { payload: unknown }): { code: string; detail?: { [k: string]: unknown } } | undefined => {
  const message = decodeMessage(block.payload as never)
  if (message.role !== "tool_call") throw new Error("not a call block")
  return message.targets === null ? (message.fault as never) : undefined
}

test("identical consecutive calls collapse into one that states how many it stands for", async () => {
  const exec = { tool: toolNameFrom("sys_exec"), input: {} as never }
  const admitted = await admitCalls(context() as never, [exec, exec, exec, exec], TIP)
  assert.equal(admitted.blocks.length, 1, "one block for the whole run")
  const fault = faultOf(admitted.blocks[0]!)!
  assert.equal(fault.code, "sys_exec_input_invalid")
  assert.equal(fault.detail?.["repeated"], 4)
  // The expectation the call violated is still taught: metering never eats
  // the lesson the fault carries.
  assert.match(String(fault.detail?.["expected"]), /at: BlockAddress/)
})

test("a pass's calls are capped, and the overflow is a record rather than a silence", async () => {
  // Distinct inputs so nothing collapses: only the wall applies.
  const calls = Array.from({ length: 40 }, (_, index) => ({
    tool: toolNameFrom("sys_exec"),
    input: { at: { ref: `program/${String(index)}` } } as never,
  }))
  const admitted = await admitCalls(context() as never, calls, TIP, 8)
  assert.equal(admitted.blocks.length, 9, "eight calls plus one overflow record")
  const overflow = faultOf(admitted.blocks[8]!)!
  assert.equal(overflow.code, "output_calls_capped")
  assert.equal(overflow.detail?.["dropped"], 32)
  assert.equal(overflow.detail?.["limit"], 8)
  // Every landed block is inert: a capped pass runs nothing it did not admit.
  for (const block of admitted.blocks) {
    const message = decodeMessage(block.payload as never)
    assert.equal(message.role === "tool_call" ? message.targets : undefined, null)
  }
})

test("distinct calls are never collapsed or capped: the meter touches only repetition and floods", async () => {
  const calls = [
    { tool: toolNameFrom("sys_ref"), input: { name: "a/b" } as never },
    { tool: toolNameFrom("sys_ref"), input: { name: "c/d" } as never },
  ]
  const admitted = await admitCalls(context() as never, calls, TIP)
  assert.equal(admitted.blocks.length, 2, "each distinct call keeps its own block")
  for (const block of admitted.blocks) {
    const fault = faultOf(block)
    assert.notEqual(fault?.code, "output_calls_capped")
    assert.equal(fault?.detail?.["repeated"], undefined)
  }
})
