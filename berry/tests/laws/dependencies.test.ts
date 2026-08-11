import { test } from "node:test"
import assert from "node:assert/strict"
import { checkArchitecture } from "../../scripts/arch-check.ts"

/**
 * The dependency walls (§17.2, §17.3, §20) — witnessed through the ONE
 * checker CI runs (scripts/arch-check.ts): layer direction, platform
 * and vendor fences, no value-import cycle, the zero-import wire
 * contract and the transport-only door. The rules live in the checker's
 * table alone, so the witness and the pipeline can never enforce
 * different walls.
 */
test("§17.2/§20 the architecture checker answers clean — walls, cycles and sealed doors in one verdict", () => {
  assert.deepEqual(checkArchitecture(), [])
})

test("§17.2 wire's mirrored vocabulary matches its minting homes — zero-import means drift is caught here", async () => {
  const wire = await import("../../server/wire.ts")
  const block = await import("../../core/block.ts")
  const table = await import("../../machine/systool-table.ts")
  assert.equal(wire.BLOCK_MESSAGE, block.MESSAGE_TYPE)
  assert.equal(wire.BLOCK_BLOB, block.BLOB_TYPE)
  assert.equal(wire.BLOCK_PROCESS, block.PROCESS_TYPE)
  assert.equal(wire.SYSTOOL_RUN, table.SYS_RUN)
})
