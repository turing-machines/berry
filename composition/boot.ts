import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"
import { fault } from "../core/fault.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, MACHINE_KIND, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import type { StoreKey } from "../core/names.ts"
import { ROOT_HEAD } from "../core/names.ts"
import { decodeMessage } from "../core/message.ts"
import type { BlockReader, StoreRecord } from "../core/store.ts"
import { foldStoreView, PREFIX_NAMESPACE, readSettledStore, TOOLS_NAMESPACE, toolStoreKey, WINDOW_AFTER_KEY } from "../core/store.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { Head } from "../machine/head.ts"
import { machineStorePair } from "../machine/systools.ts"
import { admitStoreWrite } from "../machine/admission.ts"
import { StepView } from "../machine/step-view.ts"
import type { SeedImage } from "./seed.ts"

const SEED_CONTENT_OP = "seed.content"
const SEED_ENTRY_OP = "seed.entry"
const SEED_BOUNDARY_OP = "seed.boundary"
const LEGACY_SEED_OP = "seed"
const LEGACY_PROMPTS_NAMESPACE = "prompts/"
const seedProvenance = machineProvenance(SEED_CONTENT_OP)

const seedContent = (value: JsonValue): Block =>
  BlockClass.create({
    type: MESSAGE_TYPE,
    payload: {
      role: "system",
      parts: [typeof value === "string" ? { kind: "text", text: value } : { kind: "json", value }],
    },
    provenance: seedProvenance,
    parents: [],
  })

/** One admitted seed entry: the content block, the door's minted blocks
 * (a tool's canonical descriptor), the resolved entry block and the
 * taught call input — `value` links by digest or carries the descriptor
 * whose `body` does (§8.2). */
type SeedEntry = Readonly<{ key: StoreKey; input: JsonValue; blocks: readonly Block[]; block: BlockId }>

/**
 * Every seed entry passes THE ONE WRITE DOOR (§19.5) — `admitStoreWrite`
 * with machine provenance over a view holding the content block — so the
 * seed door and the store door cannot drift: the same canonicalization,
 * the same refusals, and a defective seed descriptor refuses at boot,
 * never booting an invisible tool. Content addressing makes "unchanged"
 * a block-id equality. Systools never appear here — hardware projects by
 * default (§14.3), so the seed carries only user content.
 */
const seedEntries = (seed: SeedImage, at: RecordSnapshot): readonly SeedEntry[] => {
  const view = new StepView(at)
  const entries: SeedEntry[] = []
  const admit = (key: StoreKey, value: JsonValue, content: Block): SeedEntry => {
    view.addBlock(content)
    const write = admitStoreWrite(view, key, value, { provenance: seedProvenance })
    if (write.block === null) throw fault("seed_entry_invalid", { key }) // a seed entry is never a clear
    return { key, input: value, blocks: [content, ...write.minted], block: write.block }
  }
  // §19.5: the image declares arbitrary bindings. The loader's source
  // path is gone here; only key, typed content and canonical block remain.
  for (const binding of seed.entries) {
    const content = seedContent(binding.value)
    entries.push(admit(binding.key, content.id as string, content))
  }
  for (const tool of seed.tools) {
    const content = seedContent(tool.main)
    const descriptor = tool.descriptor
    const value: JsonValue = isJsonObject(descriptor) ? { ...descriptor, body: content.id as string } : descriptor
    entries.push(admit(toolStoreKey(tool.name), value, content))
  }
  return entries
}

const storeEntry = (tip: BlockId, entry: SeedEntry): Readonly<{ blocks: readonly Block[]; tip: BlockId }> => {
  const pair = machineStorePair(
    tip,
    SEED_ENTRY_OP,
    { key: entry.key, value: entry.input },
    { block: entry.block },
    { key: entry.key, block: entry.block },
  )
  return { blocks: [...entry.blocks, pair.call, pair.result], tip: pair.tip }
}

const seedOwned = (call: Block | undefined, key: StoreKey): boolean => {
  if (call?.provenance.kind !== MACHINE_KIND || !isJsonObject(call.provenance.data)) return false
  const op = call.provenance.data["op"]
  if (op === SEED_ENTRY_OP) return true
  // Upgrade bridge for images booted before the manifest existed. The
  // old op also stamped genesis's boundary, so only the old derived
  // namespaces can safely identify its entries.
  const spelled = key as string
  return (
    op === LEGACY_SEED_OP &&
    (spelled.startsWith(PREFIX_NAMESPACE) || spelled.startsWith(TOOLS_NAMESPACE) || spelled.startsWith(LEGACY_PROMPTS_NAMESPACE))
  )
}

/** The latest settled record for one key, with its call's provenance
 * kind — walked with the same one reader the fold consumes (§8.4). */
const latestEntryFor = (
  reader: BlockReader,
  tip: BlockId,
  key: StoreKey,
): Readonly<{ record: StoreRecord; seedOwned: boolean }> | undefined => {
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    const block = reader(cursor)
    if (block === undefined) return undefined
    const record = readSettledStore(block, reader)
    if (record !== undefined && record.key === key) {
      const message = decodeMessage(block.payload)
      const call = message.role === "tool_result" ? reader(message.call) : undefined
      return { record, seedOwned: seedOwned(call, key) }
    }
    cursor = block.parents[0]
  }
  return undefined
}

/**
 * Boot and seed reconciliation (§19.1-5). A store with no local Heads
 * boots one root Head from the image-declared reset content —
 * imported blocks alone never suppress boot, and reopening a store with
 * local Heads continues them and never replays boot. Boot stores through
 * ordinary sys_store call/result pairs with machine provenance under the
 * same table and contracts — no privileged format. On reopening,
 * composition adds a missing seed entry or replaces one whose latest
 * valid store call is still image-authored; any later writer or clear
 * relinquishes ownership and is never silently reinstalled.
 */
export const boot = async (records: RecordStore, seed: SeedImage): Promise<void> => {
  const at = await records.snapshot()
  const anyHead = at.headsInNameOrder().length > 0

  if (!anyHead) {
    const entries = seedEntries(seed, at)
    const genesis = entries.find((entry) => entry.key === seed.root)
    if (genesis === undefined) throw fault("seed_image_invalid", { root: seed.root, expected: "an admitted image entry" })
    const blocks: Block[] = []
    let tip: BlockId = genesis.block
    // The reset block must exist before any other entry can parent its
    // first call. Root first, then the remaining canonical image order.
    const ordered = [genesis, ...entries.filter((entry) => entry !== genesis)]
    for (const entry of ordered) {
      const bound = storeEntry(tip, entry)
      blocks.push(...bound.blocks)
      tip = bound.tip
    }
    // §9.4/§13.3: genesis ends by establishing the Window boundary past
    // the whole setup — the same gesture branch setup performs — so
    // boot plumbing never enters a composed window: the seed speaks
    // through Prefix and the tool table, never as replayed messages.
    const boundary = machineStorePair(
      tip,
      SEED_BOUNDARY_OP,
      { key: WINDOW_AFTER_KEY, value: tip },
      { block: tip },
      { key: WINDOW_AFTER_KEY, block: tip },
    )
    blocks.push(boundary.call, boundary.result)
    await records.commit({ blocks, headChanges: [Head.create(ROOT_HEAD, boundary.tip, [])] })
    return
  }

  const state = at.head(ROOT_HEAD)
  if (state === undefined || state.status !== "open") return
  const reader: BlockReader = (id) => at.block(id)
  const blocks: Block[] = []
  let tip = state.tip
  const entries = seedEntries(seed, at)
  for (const entry of entries) {
    const latest = latestEntryFor(reader, state.tip, entry.key)
    if (latest !== undefined && !latest.seedOwned) continue // relinquished (§19.4)
    if (latest !== undefined && latest.record.block === entry.block) continue // §5.3: unchanged is a hash equality
    const bound = storeEntry(tip, entry)
    blocks.push(...bound.blocks)
    tip = bound.tip
  }
  // §19.5 THE SEED'S OTHER HALF: any entry the image authored and no
  // longer carries is the image's to TAKE DOWN — a deleted seed tool
  // once stood on live lines as a standing trap (spawnable, its road
  // already refused at the machine). Image-authored entries alone
  // clear; a later change relinquished ownership (§19.4) and
  // stands. The graph keeps every block — clearing drops the standing
  // face, never history.
  const seeded = new Set<string>(entries.map((entry) => entry.key as string))
  for (const [key] of foldStoreView(reader, state.tip)) {
    const spelled = key as string
    if (seeded.has(spelled)) continue
    const latest = latestEntryFor(reader, state.tip, key)
    if (latest === undefined || !latest.seedOwned) continue
    const pair = machineStorePair(tip, SEED_ENTRY_OP, { key, value: null }, {}, { key, block: null })
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }
  if (blocks.length === 0) return
  await records.commit({ blocks, headChanges: [new Head(state).advance(tip, 0)] })
}
