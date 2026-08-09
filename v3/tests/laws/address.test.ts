import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isFault } from "../../core/fault.ts"
import { readBlockAddress, resolveBlock, unfoldAddressFields } from "../../core/address.ts"
import { readExecInput } from "../../core/process.ts"

/** A resolver view with no blocks and no refs: every lookup misses. */
const emptyView = {
  hasBlock: async () => false,
  getRefTarget: async () => undefined,
} as never

const mendOf = async (ref: string): Promise<string> => {
  try {
    await resolveBlock(emptyView, { ref } as never)
  } catch (error) {
    if (isFault(error)) return String((error.fault.detail as { [k: string]: unknown })["mend"])
    throw error
  }
  throw new Error("resolveBlock must fault on a missing ref")
}

test("ref_not_found teaches the binding law for binding-namespace names, the ref law otherwise", async () => {
  // The class: sys_read({ ref: "prefix/instructions/machine.md" }) answered
  // "set the name first with sys_ref" — prescribing ref creation for a
  // binding key that is not a ref at all.
  const bindingMend = await mendOf("prefix/instructions/machine.md")
  assert.match(bindingMend, /binding key/)
  assert.match(bindingMend, /no read is needed/)
  const refMend = await mendOf("program/echo")
  assert.match(refMend, /sys_ref/)
})

const DIGEST = `sha256:${"a".repeat(64)}`

const addressMendOf = (value: JsonValue): string => {
  try {
    readBlockAddress(value)
  } catch (error) {
    if (isFault(error)) return String((error.fault.detail as { [k: string]: unknown })["mend"])
    throw error
  }
  throw new Error("readBlockAddress must fault on an unreadable shape")
}

test("block_address_invalid mend is computed from the observed shape, never one unconditional text", () => {
  // The class: a live tape's { block, args, stream } — tool fields folded
  // into the address — drew "a HeadName is not a BlockAddress; use sys_send
  // for Head IPC" and two blind retries: the mend never matched its trigger.
  const folded = addressMendOf({ block: DIGEST, args: { item: "x" }, stream: "lines" })
  assert.match(folded, /beside the address/)
  assert.match(folded, /args, stream/)
  assert.doesNotMatch(folded, /sys_send/)
  assert.match(addressMendOf({ head: "main" }), /sys_send/)
  assert.match(addressMendOf({ block: DIGEST, ref: "program/echo" }), /never both/)
  assert.match(addressMendOf(7), /digest/)
})

test("a tool's sibling fields folded into `at` unfold to their canonical place with a stated reading", () => {
  // The live tape's exact first sys_exec shape.
  const read = readExecInput({
    at: { block: DIGEST, args: ["boom"], stream: "whole" },
  })
  assert.deepEqual(read.value["at"], { block: DIGEST })
  assert.deepEqual(read.value["args"], ["boom"])
  assert.equal(read.value["stream"], "whole")
  assert.ok(read.readings.some((r) => r.includes("tool fields stand beside the address")))
})

test("a field standing beside the address wins over its folded copy, and the drop is stated", () => {
  const read = unfoldAddressFields(
    { at: { block: DIGEST, stream: "lines" }, stream: "whole" },
    "at",
    ["args", "stdin", "stream"],
  )
  assert.deepEqual(read.value["at"], { block: DIGEST })
  assert.equal(read.value["stream"], "whole")
  assert.ok(read.readings.some((r) => r.includes("ignored stream")))
})

test("unknown extra keys inside `at` never unfold: the strict fault teaches instead", () => {
  const read = unfoldAddressFields({ at: { block: DIGEST, banana: 1 } }, "at", ["args", "stdin", "stream"])
  assert.deepEqual(read.value, { at: { block: DIGEST, banana: 1 } })
  assert.equal(read.readings.length, 0)
})
