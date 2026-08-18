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
  // §3.4: the wire's provenance vocabulary mirrors core's — the glass
  // filters on PROVENANCE_MACHINE today; the pin keeps every kind one
  // spelling so a future filter can never drift.
  assert.equal(wire.PROVENANCE_MACHINE, block.MACHINE_KIND)
  assert.equal(wire.PROVENANCE_MODEL, block.MODEL_KIND)
  assert.equal(wire.PROVENANCE_PROCESS, block.PROCESS_KIND)
  assert.equal(wire.PROVENANCE_ADAPTER, block.ADAPTER_KIND)
  // §14.9: the settled-store result field — the glass filters on it;
  // one spelling with core's result vocabulary.
  const message = await import("../../core/message.ts")
  assert.equal(wire.RESULT_STORE, message.STORE_FIELD)
})

test("§21 the projection's door spellings match their minting homes — the indexer wall means drift is caught here", async () => {
  const feed = await import("../../indexer/feed.ts")
  const block = await import("../../core/block.ts")
  assert.equal(feed.DOOR_MESSAGE, block.MESSAGE_TYPE)
  assert.equal(feed.DOOR_BLOB, block.BLOB_TYPE)
  assert.equal(feed.DOOR_MACHINE_KIND, block.MACHINE_KIND)
})

// ---- compile-time pins: wire's mirrored SHAPES stay mutually
// assignable with the machine's own — both directions, so an added or
// renamed field on EITHER side reddens `npm run check` through tsc
// before any test runs. (http.ts only types machine→wire, one way.)
import { PART_BLOCK, PART_JSON, PART_TEXT } from "../../server/wire.ts"
import type * as Wire from "../../server/wire.ts"
import type { Activity as MachineActivity, ActivityState as MachineActivityState, Notice as MachineNotice, Phase as MachinePhase } from "../../machine/observation.ts"
import type { ProcessEvent as WireProcessEvent } from "../../ports/computer.ts"
import type { ProcessRecord as RecordedProcess } from "../../core/process.ts"

// §11: the Computer wire's event alphabet (stdout/stderr/exit) stays
// WITHIN the record's event spellings — the machine converts between
// the two, and a renamed kind on either side reddens tsc here.
const _processAlphabetPin: WireProcessEvent["kind"] extends RecordedProcess["event"] ? true : never = true
void _processAlphabetPin
import type { ModelCard as PortModelCard, ModelUsage } from "../../ports/model.ts"
import type { MeterReading as PortMeterReading } from "../../ports/meter.ts"
import type { UsageTotals as CoreUsageTotals } from "../../core/usage.ts"
import type { Fault as CoreFault } from "../../core/fault.ts"
import type { MessagePart } from "../../core/message.ts"
import type { Announcement as DesktopAnnouncement } from "../../clients/desktop/src/announce.ts"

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
// §10.22: the port's card and the wire's view are ONE shape both ways —
// http.ts ties only machine→wire, so a wire-only optional field would
// go silently dead without this pin.
const _card: MutuallyAssignable<PortModelCard, Wire.ModelCardView> = true
// §10.8/§12.13: the desktop shell may not read the wire (its wall is
// shell-api), so its announcement restates the shape — pinned here,
// where tests lawfully reach both sides.
const _announce: MutuallyAssignable<DesktopAnnouncement, Wire.AnnounceInput> = true
// §10.20: the meter port's reading and the wire's view are one shape.
const _meter: MutuallyAssignable<PortMeterReading, Wire.MeterView> = true
// §10.10: the usage folds' totals and the wire's breakdown are one shape.
const _usageTotals: MutuallyAssignable<CoreUsageTotals, Wire.UsageBreakdownView> = true
void _phase, _activityState, _activity, _noticeToWire, _noticeKinds, _usage, _fault, _partKinds, _card, _announce, _meter, _usageTotals

test("§10.8 the announce cap has one value on both sides of the wall — the machine's slice and the wire's stated contract", async () => {
  const wire = await import("../../server/wire.ts")
  const machine = await import("../../machine/machine.ts")
  assert.equal(wire.ANNOUNCE_STATEMENT_CAP, machine.ANNOUNCE_STATEMENT_CAP, "a statement composed under the wire's cap is never silently cut by the machine's")
})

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
  // The notice wire's silence window and the door default, restated by
  // the other walled/plain-JS consumers — the same pin law.
  const spelled = wire.NOTICE_SILENCE_MS.toLocaleString("en-US").replace(/,/g, "_")
  assert.ok(serve.includes(`SILENCE_MS = ${spelled}`), "indexer silence window = NOTICE_SILENCE_MS")
  const bridge = await readFile(new URL("../../clients/attach-host/main.mjs", import.meta.url), "utf8")
  assert.ok(bridge.includes(`STREAM_SILENCE_MS = ${spelled}`), "attach-host silence window = NOTICE_SILENCE_MS")
  assert.ok(bridge.includes(`http://127.0.0.1:${wire.DEFAULT_DOOR_PORT}`), "attach-host machine default = DEFAULT_DOOR_PORT")
  const desktopDev = await readFile(new URL("../../clients/desktop/dev.mjs", import.meta.url), "utf8")
  assert.ok(desktopDev.includes(`:${wire.DEFAULT_DOOR_PORT}`), "desktop dev default = DEFAULT_DOOR_PORT")
})
