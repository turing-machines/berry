import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { BlockId, Bytes } from "../core/codec.ts"
import { fault } from "../core/fault.ts"
import type { Block } from "../core/block.ts"
import { MACHINE_KIND } from "../core/block.ts"
import type { MapKey } from "../core/names.ts"
import { ROOT_HEAD, mapKeyFrom } from "../core/names.ts"
import { decodeMessage } from "../core/message.ts"
import type { BlockReader, MapEntry, StoreRecord, MapView } from "../core/store.ts"
import { SYSTEM_KEY, foldMap, readSettledStore, readStoredJson, WINDOW_AFTER_KEY } from "../core/store.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import { decodeBundle, rootsOf } from "../core/bundle.ts"
import { closureOf } from "../core/graph.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import { Head } from "../machine/head.ts"
import { systemDeclaration, machineStorePair, mapCheckpointBlocks } from "../machine/systools.ts"
import { readValueOperand } from "../machine/admission.ts"
import { StepView } from "../machine/step-view.ts"
import { SEED_BOUNDARY_OP, SEED_ENTRY_OP } from "./bake.ts"

/** §19.1: BOOT IS A RUN — the reset vector is the root head's own run
 * spec, the SAME RunInput vocabulary every head is assembled from,
 * addressed by the one reset name composition already owns. */
const RESET_SPEC_KEY: MapKey = mapKeyFrom(`run/${ROOT_HEAD}/spec`)

/** The bundle decoded once: the genesis tip and the wiring — the §8.4
 * fold over the bundle's own chain, `window/after` excluded (the
 * boundary is genesis's alone, §19.2), in canonical key order. */
type SeedBundle = Readonly<{
  read: BlockReader
  tip: BlockId
  fold: MapView
  entries: readonly (readonly [MapKey, MapEntry])[]
  blobs: readonly Readonly<{ bytes: Bytes }>[]
  blocks: readonly Block[]
}>

const readSeedBundle = (bytes: Bytes): SeedBundle => {
  const decoded = decodeBundle(bytes)
  const byId = new Map<BlockId, Block>(decoded.blocks.map((block) => [block.id, block]))
  const read: BlockReader = (id) => byId.get(id)
  const tips = rootsOf(decoded.blocks)
  const tip = tips[0]
  if (tips.length !== 1 || tip === undefined) {
    throw fault("seed_bundle_invalid", { expected: "one genesis tip", observed: tips.length })
  }
  const fold = foldMap(read, tip)
  const entries = [...fold.entries()]
    .filter(([key]) => key !== WINDOW_AFTER_KEY)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  if (entries.length === 0) {
    throw fault("seed_bundle_invalid", { expected: "at least one wired entry", observed: "an empty store fold" })
  }
  return { read, tip, fold, entries, blobs: decoded.blobs, blocks: decoded.blocks }
}

/** The taught call input of an entry's own pair, reused verbatim for
 * the fresh reconciliation pair — the bundle already speaks the §8.2
 * spelling, and a second spelling here would be a second door. */
const inputOf = (read: BlockReader, key: MapKey, entry: MapEntry): JsonValue => {
  const result = read(entry.result)
  const message = result === undefined ? undefined : decodeMessage(result.payload)
  if (message !== undefined && message.role === "tool_result") {
    const call = read(message.call)
    const callMessage = call === undefined ? undefined : decodeMessage(call.payload)
    if (callMessage !== undefined && callMessage.role === "tool_call") return callMessage.input
  }
  throw fault("seed_bundle_invalid", { key, expected: "a settled store pair behind every wired entry" })
}

/** §19.1 the reset derived from the bundle: the root head's system region,
 * assembled by the SAME minter every spawn uses (§13.3) from the same
 * spec shape — the spec's ordered `context` references, each
 * resolved through the one §8.2 reader over the bundle's own fold. No
 * spawn note: the root is nobody's spawn (§6.7). Boot reads the spec
 * NARROWLY — `context` only: the root's lifecycle is
 * §19.1's law, and `input`/`config`/`store` stay the run door's. A
 * seed without the spec boots a bare head — lawful; a
 * malformed spec refuses HERE, before any machine serves. */
const resetOf = (bundle: SeedBundle): Readonly<{ declaration: Block; minted: readonly Block[] }> | undefined => {
  const spec = bundle.fold.get(RESET_SPEC_KEY)
  if (spec === undefined) return undefined
  const block = bundle.read(spec.block)
  const stated = block === undefined ? undefined : readStoredJson(block)
  if (!isJsonObject(stated)) {
    throw fault("seed_bundle_invalid", { key: RESET_SPEC_KEY, expected: "a stored RunInput — the head spec shape" })
  }
  // THE BIRTH IS A MAP (§13.3): the reset vector reads the spec's one
  // `system` entry — the root head\'s standing declaration.
  const rawMap = stated["map"]
  const systemEntry = Array.isArray(rawMap)
    ? rawMap.find((held) => isJsonObject(held) && held["key"] === (SYSTEM_KEY as string))
    : undefined
  const declared = isJsonObject(systemEntry) ? systemEntry["value"] : undefined
  if (declared === undefined) return undefined // no declaration — a bare head, lawful
  if (!Array.isArray(declared) || declared.length === 0) {
    throw fault("seed_bundle_invalid", { key: RESET_SPEC_KEY, expected: '`map` with { key: "system", value: [non-empty ordered references] }' })
  }
  const snapshot: RecordSnapshot = {
    block: (id) => bundle.read(id),
    blockIds: () => [],
    head: () => undefined,
    headsInNameOrder: () => [],
  }
  const view = new StepView(snapshot, bundle.fold)
  const minted: Block[] = []
  const pins: BlockId[] = []
  for (const [at, element] of declared.entries()) {
    const ref = readValueOperand(view, element as JsonValue, `$.context[${at}]`)
    minted.push(...ref.minted)
    pins.push(ref.block)
  }
  return { declaration: systemDeclaration(pins), minted }
}

/** §19.4: ownership is provenance — exactly the seed's own entry op.
 * A store from an earlier op era reads as relinquished whole; its
 * clean road is a fresh line, never an archaeology bridge. */
const seedOwned = (call: Block | undefined): boolean =>
  call?.provenance.kind === MACHINE_KIND && isJsonObject(call.provenance.data) && call.provenance.data["op"] === SEED_ENTRY_OP

/** The latest settled record for one key, with its call's provenance
 * kind — walked with the same one reader the fold consumes (§8.4). */
const latestEntryFor = (
  reader: BlockReader,
  tip: BlockId,
  key: MapKey,
): Readonly<{ record: StoreRecord; seedOwned: boolean }> | undefined => {
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    const block = reader(cursor)
    if (block === undefined) return undefined
    const record = readSettledStore(block, reader)
    if (record !== undefined && record.key === key) {
      const message = decodeMessage(block.payload)
      const call = message.role === "tool_result" ? reader(message.call) : undefined
      return { record, seedOwned: seedOwned(call) }
    }
    cursor = block.parents[0]
  }
  return undefined
}

/**
 * Boot and seed reconciliation (§19.1-5). Boot consumes ONLY the §5.6
 * byte form — the baked bundle — and returns its tip, the seed's
 * content-addressed version. BOOT IS A RUN: every head, the root
 * included, is assembled from ONE spec shape (the run door's own
 * RunInput) by ONE declaration machinery — a store with no local Heads lands
 * the ground, mints the root's `context` declaration from
 * `run/main/spec` (the same §13.3 minter every spawn rides), closes
 * `window/after` past the setup, and opens the head; without a reset
 * spec the head opens bare at the bundle tip. Imported blocks alone
 * never suppress boot, and reopening a store with local Heads
 * continues them and never replays boot. On reopening, composition
 * adds a missing seed entry or replaces one whose latest valid store
 * call is still seed-authored — the derived `context` declaration
 * reconciles the same way — carried as the entry's own closure plus a
 * fresh machine pair on the live line; any later writer or clear
 * relinquishes ownership and is never silently reinstalled.
 */
export const boot = async (records: RecordStore, blobs: BlobStore, bytes: Bytes): Promise<BlockId> => {
  const bundle = readSeedBundle(bytes)
  const reset = resetOf(bundle)
  const at = await records.snapshot()

  if (at.headsInNameOrder().length === 0) {
    // §5.9: blob bytes durable before the commit that references them.
    for (const blob of bundle.blobs) await blobs.put(blob.bytes)
    if (reset === undefined) {
      await records.commit({ blocks: bundle.blocks, headChanges: [Head.create(ROOT_HEAD, bundle.tip, [])] })
      return bundle.tip
    }
    const context = machineStorePair(
      bundle.tip,
      SEED_ENTRY_OP,
      { key: SYSTEM_KEY, value: reset.declaration.id },
      { block: reset.declaration.id },
      { key: SYSTEM_KEY, block: reset.declaration.id },
    )
    // §8.4: the seed is born checkpointed — the machine lays the fold
    // beside genesis, so the root's cold walk ends here, not at the
    // first entry.
    const checkpoint = mapCheckpointBlocks(bundle.read, context.tip, [...reset.minted, reset.declaration, context.call, context.result])
    // §19.2: genesis ends by establishing the boundary past the whole
    // setup — the same gesture every branch setup performs.
    const boundary = machineStorePair(
      checkpoint.tip,
      SEED_BOUNDARY_OP,
      { key: WINDOW_AFTER_KEY, value: checkpoint.tip },
      { block: checkpoint.tip },
      { key: WINDOW_AFTER_KEY, block: checkpoint.tip },
    )
    await records.commit({
      blocks: [...bundle.blocks, ...reset.minted, reset.declaration, context.call, context.result, ...checkpoint.blocks, boundary.call, boundary.result],
      headChanges: [Head.create(ROOT_HEAD, boundary.tip, [])],
    })
    return bundle.tip
  }

  const state = at.head(ROOT_HEAD)
  if (state === undefined || state.status !== "open") return bundle.tip
  const reader: BlockReader = (id) => at.block(id)
  const blocks: Block[] = []
  const carried = new Set<string>()
  let tip = state.tip
  const place = (key: MapKey, block: BlockId, input: JsonValue, fresh: readonly Block[]): void => {
    const latest = latestEntryFor(reader, state.tip, key)
    if (latest !== undefined && !latest.seedOwned) return // relinquished (§19.4)
    if (latest !== undefined && latest.record.block === block) return // §5.3: unchanged is a hash equality
    for (const one of fresh) {
      if (at.block(one.id) === undefined && !carried.has(one.id)) {
        carried.add(one.id)
        blocks.push(one)
      }
    }
    const pair = machineStorePair(tip, SEED_ENTRY_OP, input, { block }, { key, block })
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }
  for (const [key, entry] of bundle.entries) {
    // The entry travels as its closure (§5.6) — the store's idempotent
    // admission makes the already-present prefix a no-op.
    place(key, entry.block, inputOf(bundle.read, key, entry), closureOf(bundle.read, [entry.block]))
  }
  // §19.1: the reset's derived declaration reconciles as an ordinary
  // seed entry — a changed spec or prompt re-declares the root's region;
  // a model's own re-declaration relinquished the key and stands.
  if (reset !== undefined) {
    place(SYSTEM_KEY, reset.declaration.id, { key: SYSTEM_KEY, value: reset.declaration.id }, [
      ...reset.minted,
      reset.declaration,
    ])
  }
  // §19.5 THE SEED'S OTHER HALF: any entry the seed authored and no
  // longer carries is the seed's to TAKE DOWN — a deleted seed tool
  // once stood on live lines as a standing trap (spawnable, its road
  // already refused at the machine). Seed-authored entries alone
  // clear; a later change relinquished ownership (§19.4) and
  // stands. The graph keeps every block — clearing drops the standing
  // face, never history.
  const seeded = new Set<string>(bundle.entries.map(([key]) => key as string))
  if (reset !== undefined) seeded.add(SYSTEM_KEY as string)
  for (const [key] of foldMap(reader, state.tip)) {
    if (seeded.has(key as string)) continue
    // §5.6's own words: `window/after` never enters — a position on a
    // trajectory is not wiring, and the boundary is never the seed's
    // to take down (a swept boundary once re-exposed genesis plumbing
    // to the window).
    if (key === WINDOW_AFTER_KEY) continue
    const latest = latestEntryFor(reader, state.tip, key)
    if (latest === undefined || !latest.seedOwned) continue
    const pair = machineStorePair(tip, SEED_ENTRY_OP, { key, value: null }, {}, { key, block: null })
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }
  if (blocks.length === 0) return bundle.tip
  for (const blob of bundle.blobs) await blobs.put(blob.bytes) // §5.9, idempotent
  await records.commit({ blocks, headChanges: [new Head(state).advance(tip, 0)] })
  return bundle.tip
}
