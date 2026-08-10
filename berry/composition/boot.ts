import type { JsonValue } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"
import { CODEC } from "../core/codec.ts"
import { fault } from "../core/fault.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, MACHINE_KIND, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import type { BindingKey, HeadName } from "../core/names.ts"
import { ROOT_HEAD } from "../core/names.ts"
import { decodeMessage } from "../core/message.ts"
import type { BindingRecord } from "../core/binding.ts"
import { PREFIX_NAMESPACE, readSettledBinding, TOOLS_NAMESPACE, WINDOW_AFTER_KEY } from "../core/binding-view.ts"
import type { BlockReader } from "../core/binding-view.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { Head } from "../machine/head.ts"
import { machineBindPair } from "../machine/systools.ts"
import { readLawfulBinding } from "../machine/admission.ts"
import type { SeedImage } from "./seed.ts"

const seedProvenance = machineProvenance("seed")

const seedMessage = (text: string): Block =>
  BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text }] },
    provenance: seedProvenance,
    parents: [],
  })

type SeedEntry = Readonly<{ key: BindingKey; value?: JsonValue; content: Block }>

/** Every seed entry as one immutable content message plus one ordinary
 * binding (§19.4): content addressing makes "unchanged" a hash equality.
 * Systools never appear here — hardware projects by default (§14.3), so
 * the seed carries only user content. §19.5: each entry passes the one
 * write reading sys_bind admission uses — canonicalized the same way,
 * refused the same way — so the seed door and the binding door cannot
 * drift and a defective seed descriptor refuses at boot, never booting
 * an invisible tool.
 */
const seedEntries = (seed: SeedImage): readonly SeedEntry[] => {
  const entries: SeedEntry[] = []
  const admit = (key: string, value: JsonValue | undefined, content: Block): SeedEntry => {
    const raw: { [k: string]: JsonValue } = { key, address: { block: content.id } }
    if (value !== undefined) raw["value"] = value
    const read = readLawfulBinding(raw)
    return { key: read.key, ...(read.value !== undefined && read.value !== null ? { value: read.value } : {}), content }
  }
  // §19.5: identity.md is standing content like every other seed file —
  // bound as `prefix/identity`, it speaks in every window's system
  // region instead of riding as a replayed trajectory message.
  entries.push(admit(`${PREFIX_NAMESPACE}identity`, undefined, seedMessage(seed.identity)))
  for (const instruction of seed.instructions) {
    entries.push(admit(`${PREFIX_NAMESPACE}${instruction.path}`, undefined, seedMessage(instruction.text)))
  }
  for (const tool of seed.tools) {
    entries.push(admit(`${TOOLS_NAMESPACE}${tool.name}`, tool.descriptor, seedMessage(tool.main)))
  }
  return entries
}

const bindEntry = (tip: BlockId, entry: SeedEntry): Readonly<{ blocks: readonly Block[]; tip: BlockId }> => {
  const record: { [k: string]: JsonValue } = { key: entry.key, address: { block: entry.content.id } }
  if (entry.value !== undefined) record["value"] = entry.value
  const pair = machineBindPair(tip, "seed", record, { address: entry.content.id }, record)
  return { blocks: [entry.content, pair.call, pair.result], tip: pair.tip }
}

/** The latest settled binding for one key, with its call's provenance
 * kind — walked with the same one reader the fold consumes (§9.2). */
const latestBindingFor = (
  reader: BlockReader,
  tip: BlockId,
  key: BindingKey,
): Readonly<{ record: BindingRecord; authoredBy: string }> | undefined => {
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    const block = reader(cursor)
    if (block === undefined) return undefined
    const record = readSettledBinding(block, reader)
    if (record !== undefined && record.key === key) {
      const message = decodeMessage(block.payload)
      const call = message.role === "tool_result" ? reader(message.call) : undefined
      return { record, authoredBy: call?.provenance.kind ?? "unknown" }
    }
    cursor = block.parents[0]
  }
  return undefined
}

const sameAsSeed = (record: BindingRecord, entry: SeedEntry): boolean => {
  if (record.address === undefined || !("block" in record.address) || record.address.block !== entry.content.id) return false
  if (entry.value === undefined) return record.value === undefined
  try {
    return record.value !== undefined && record.value !== null && CODEC.text(record.value) === CODEC.text(entry.value)
  } catch {
    return false
  }
}

/**
 * Boot and seed reconciliation (§19.1-5). A store with no local Heads
 * boots one root Head from the composition-supplied identity message —
 * imported blocks alone never suppress boot, and reopening a store with
 * local Heads continues them and never replays boot. Boot binds through
 * ordinary sys_bind call/result pairs with machine provenance under the
 * same table and contracts — no privileged format. On reopening,
 * composition adds a missing seed entry or replaces one whose latest
 * valid binding call is still Machine-authored; a Model-authored change
 * or clear relinquishes ownership and is never silently reinstalled.
 */
export const boot = async (records: RecordStore, seed: SeedImage, root: HeadName = ROOT_HEAD): Promise<void> => {
  const at = await records.snapshot()
  const anyHead = at.headsInNameOrder().length > 0

  if (!anyHead) {
    const entries = seedEntries(seed)
    const genesis = entries[0] // prefix/identity — the seed image always carries it
    if (genesis === undefined) throw fault("seed_identity_missing", { expected: "seed/identity.md" })
    const blocks: Block[] = []
    let tip: BlockId = genesis.content.id
    for (const entry of entries) {
      const bound = bindEntry(tip, entry)
      blocks.push(...bound.blocks)
      tip = bound.tip
    }
    // §9.8/§13.3: genesis ends by establishing the Window boundary past
    // the whole setup — the same gesture branch setup performs — so
    // boot plumbing never enters a composed window: the seed speaks
    // through Prefix and the tool table, never as replayed messages.
    const boundary = machineBindPair(
      tip,
      "seed",
      { key: WINDOW_AFTER_KEY, address: { block: tip } },
      { address: tip },
      { key: WINDOW_AFTER_KEY, address: { block: tip } },
    )
    blocks.push(boundary.call, boundary.result)
    await records.commit({ blocks, applyRefs: [], headChanges: [Head.create(root, boundary.tip, [])] })
    return
  }

  const state = at.head(root)
  if (state === undefined || state.status !== "open") return
  const reader: BlockReader = (id) => at.block(id)
  const blocks: Block[] = []
  let tip = state.tip
  for (const entry of seedEntries(seed)) {
    const latest = latestBindingFor(reader, state.tip, entry.key)
    if (latest !== undefined && latest.authoredBy !== MACHINE_KIND) continue // relinquished (§19.4)
    if (latest !== undefined && sameAsSeed(latest.record, entry)) continue
    const bound = bindEntry(tip, entry)
    blocks.push(...bound.blocks)
    tip = bound.tip
  }
  if (blocks.length === 0) return
  await records.commit({ blocks, applyRefs: [], headChanges: [new Head(state).advance(tip, 0)] })
}
