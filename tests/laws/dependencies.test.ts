import { test } from "node:test"
import assert from "node:assert/strict"
import { checkArchitecture } from "../../scripts/arch-check.ts"

/**
 * The dependency walls (§23) — witnessed through the ONE
 * checker CI runs (scripts/arch-check.ts): layer direction, platform
 * and vendor fences, no value-import cycle, the zero-import wire
 * contract and the transport-only door. The rules live in the checker's
 * table alone, so the witness and the pipeline can never enforce
 * different walls.
 */
test("§23 the architecture checker answers clean — walls, cycles and sealed doors in one verdict", () => {
  assert.deepEqual(checkArchitecture(), [])
})

test("§23.3 wire's mirrored vocabulary matches its minting homes — zero-import means drift is caught here", async () => {
  const wire = await import("../../server/wire.ts")
  const block = await import("../../core/block.ts")
  const table = await import("../../machine/systool-table.ts")
  assert.equal(wire.BLOCK_MESSAGE, block.MESSAGE_TYPE)
  assert.equal(wire.BLOCK_BLOB, block.BLOB_TYPE)
  assert.equal(wire.BLOCK_PROCESS, block.PROCESS_TYPE)
  assert.equal(wire.SYSTOOL_RUN, table.SYS_RUN)
  // §3.4: the app filters its feed on these — a silently drifted kind
  // hides every model bubble on the glass.
  assert.equal(wire.PROVENANCE_MACHINE, block.MACHINE_KIND)
  assert.equal(wire.PROVENANCE_MODEL, block.MODEL_KIND)
  assert.equal(wire.PROVENANCE_PROCESS, block.PROCESS_KIND)
  assert.equal(wire.PROVENANCE_ADAPTER, block.ADAPTER_KIND)
})

// ---- compile-time pins: wire's mirrored SHAPES stay mutually
// assignable with the machine's own — both directions, so an added or
// renamed field on EITHER side reddens `npm run check` through tsc
// before any test runs. (http.ts only types machine→wire, one way.)
import { PART_BLOCK, PART_JSON, PART_TEXT } from "../../server/wire.ts"
import type * as Wire from "../../server/wire.ts"
import type { Activity as MachineActivity, ActivityState as MachineActivityState, Notice as MachineNotice, Phase as MachinePhase } from "../../machine/observation.ts"
import type { ModelUsage } from "../../ports/model.ts"
import type { Fault as CoreFault } from "../../core/fault.ts"
import type { MessagePart } from "../../core/message.ts"

type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never
const _phase: MutuallyAssignable<MachinePhase, Wire.ActivityPhase> = true
const _activityState: MutuallyAssignable<MachineActivityState, Wire.ActivityState> = true
const _activity: MutuallyAssignable<MachineActivity, Wire.Activity> = true
// Notice carries branded identities (HeadName, BlockId) that travel as
// plain strings on the wire — so the pin is one-way assignability plus
// variant-set equality, not mutual shape identity.
const _noticeToWire: (notice: MachineNotice) => Wire.Notice = (notice) => notice
const _noticeKinds: MutuallyAssignable<MachineNotice["kind"], Wire.Notice["kind"]> = true
const _usage: MutuallyAssignable<ModelUsage, Wire.Usage> = true
const _fault: MutuallyAssignable<CoreFault, Wire.Fault> = true
// §3.5: wire's part-kind constants are members of core's one alphabet.
const _partKinds: readonly MessagePart["kind"][] = [PART_TEXT, PART_JSON, PART_BLOCK]
void _phase, _activityState, _activity, _noticeToWire, _noticeKinds, _usage, _fault, _partKinds

test("§19.3 the port defaults restated across walls stay pinned to wire's one home", async () => {
  const { readFile } = await import("node:fs/promises")
  const wire = await import("../../server/wire.ts")
  // indexer is walled off from every layer, so its standalone entry
  // restates the numbers; dev.sh is shell. Both pin here.
  const serve = await readFile(new URL("../../indexer/serve.ts", import.meta.url), "utf8")
  assert.ok(serve.includes(`?? ${wire.DEFAULT_RECALL_PORT})`), "indexer standalone default = DEFAULT_RECALL_PORT")
  assert.ok(serve.includes(`:${wire.DEFAULT_DOOR_PORT}`), "indexer standalone door default = DEFAULT_DOOR_PORT")
  const dev = await readFile(new URL("../../scripts/dev.sh", import.meta.url), "utf8")
  assert.ok(dev.includes(`PORT="\${PORT:-${wire.DEFAULT_DOOR_PORT}}"`), "dev.sh door default = DEFAULT_DOOR_PORT")
})
