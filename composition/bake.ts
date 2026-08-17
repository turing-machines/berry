import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { fault } from "../core/fault.ts"
import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import { CODEC, utf8Strict } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, BLOB_TYPE, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import type { StoreKey } from "../core/names.ts"
import { storeKeyFrom } from "../core/names.ts"
import { WINDOW_AFTER_KEY } from "../core/store.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import type { TreeEntry } from "../core/tree.ts"
import { mintTree } from "../core/tree.ts"
import { encodeBundle, measureBundle } from "../core/bundle.ts"
import { machineStorePair } from "../machine/systools.ts"
import { admitStoreWrite } from "../machine/admission.ts"
import { StepView } from "../machine/step-view.ts"
import { parseYaml } from "../adapters/yaml.ts"

/**
 * The bake (§19.5): the deterministic compiler from the seed's plain
 * source tree to THE SEED BUNDLE — the §5.6 byte form of the genesis
 * closure: content blocks, the chain of machine-authored store pairs
 * and the final `window/after` boundary. The tip's BlockId is the
 * seed's version; two bakes of one tree are byte-identical, so the
 * artifact and an in-process bake can never disagree.
 *
 * THE PATH IS THE KEY. The extension is the codec and never enters the
 * key: `.md` is one text content value, `.json` one parsed JSON value,
 * a bare directory a namespace, a `<name>.tree/` directory one §11.10
 * file tree under one key, and a `tools/<name>/` directory is read by
 * the KEY CLASS — the same classifier the write door consults — as
 * `schema.json` (exactly the stored descriptor) plus `main` (the
 * implementation block). Dot-prefixed names are the bake's own and
 * load nothing; any other shape refuses at bake, never at a booted
 * machine.
 */

export const SEED_CONTENT_OP = "seed.content"
export const SEED_ENTRY_OP = "seed.entry"
export const SEED_BOUNDARY_OP = "seed.boundary"
const seedProvenance = machineProvenance(SEED_CONTENT_OP)

/** §19.1: genesis is POSITIONAL — the chain follows canonical key
 * order and its first entry roots it, whatever the name: no entry
 * name or namespace carries meaning to the bake. An empty prefix is
 * lawful (a machine with no standing prompt); only an entirely empty
 * seed refuses, because nothing would root the chain. */

const TREE_SUFFIX = ".tree"

/** The extension table `seed/tools/write_file/main` also carries — an
 * authoring convenience only: the media type lives in the descriptor,
 * never in law. Unknown extensions fall to the UTF-8 split below. */
const MEDIA_TYPES: Readonly<{ [ext: string]: string }> = {
  html: "text/html",
  htm: "text/html",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  py: "text/x-python",
  sh: "application/x-sh",
  css: "text/css",
  json: "application/json",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  xml: "application/xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  pdf: "application/pdf",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
}

const decodesUtf8 = (bytes: Bytes): boolean => {
  try {
    utf8Strict.decode(bytes)
    return true
  } catch {
    return false
  }
}

const mediaTypeOf = (path: string, bytes: Bytes): string => {
  const dot = path.lastIndexOf(".")
  const declared = dot === -1 ? undefined : MEDIA_TYPES[path.slice(dot + 1).toLowerCase()]
  return declared ?? (decodesUtf8(bytes) ? "text/plain" : "application/octet-stream")
}

type TreeFile = Readonly<{ path: string; bytes: Bytes }>

type Source =
  | Readonly<{ kind: "text"; key: StoreKey; text: string }>
  | Readonly<{ kind: "json"; key: StoreKey; value: JsonValue }>
  | Readonly<{ kind: "tool"; key: StoreKey; descriptor: JsonValue; main: string }>
  | Readonly<{ kind: "tree"; key: StoreKey; files: readonly TreeFile[] }>

const sourceFault = (path: string, expected: string): never => {
  throw fault("seed_source_invalid", { path, expected })
}

/** Byte-ordered names with the bake's own dot-prefixed entries dropped —
 * the one traversal order, so host readdir order never enters an id. */
const sortedEntries = async (dir: string) => {
  const entries = await readdir(dir, { withFileTypes: true })
  return entries
    .filter((entry) => !entry.name.startsWith("."))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

const keyOf = (segments: readonly string[], shown: string): StoreKey => {
  try {
    return storeKeyFrom(segments.join("/"))
  } catch {
    return sourceFault(shown, "a path spelling a lawful store key")
  }
}

const readTreeFiles = async (dir: string, prefix: string): Promise<readonly TreeFile[]> => {
  const out: TreeFile[] = []
  for (const entry of await sortedEntries(dir)) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...(await readTreeFiles(join(dir, entry.name), path)))
    else out.push({ path, bytes: new Uint8Array(await readFile(join(dir, entry.name))) })
  }
  return out
}

const readTool = async (dir: string, shown: string): Promise<Readonly<{ descriptor: JsonValue; main: string }>> => {
  for (const entry of await sortedEntries(dir)) {
    if (entry.name !== "schema.json" && entry.name !== "main") {
      sourceFault(`${shown}/${entry.name}`, "a tools/<name>/ directory holds exactly schema.json and main")
    }
  }
  const schemaText = await readFile(join(dir, "schema.json"), "utf8").catch(() =>
    sourceFault(`${shown}/schema.json`, "schema.json beside main — the tools/* key class"),
  )
  let descriptor: JsonValue
  try {
    descriptor = JSON.parse(schemaText) as JsonValue
  } catch (error) {
    return sourceFault(`${shown}/schema.json`, `one JSON descriptor object (${String(error).slice(0, 120)})`)
  }
  const main = await readFile(join(dir, "main"), "utf8").catch(() =>
    sourceFault(`${shown}/main`, "main beside schema.json"),
  )
  return { descriptor, main }
}

const SOURCE_SHAPE = "an .md, .json or .yaml entry, a namespace directory, a <name>.tree/ directory, or a tools/<name>/ directory"

const readSources = async (dir: string, segments: readonly string[], out: Source[]): Promise<void> => {
  for (const entry of await sortedEntries(dir)) {
    const shown = [...segments, entry.name].join("/")
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (segments.length === 1 && segments[0] === "skills") {
        // §19.5: the STANDARD skills layout — seed/skills/ is a plain
        // set of skill folders, drop-in compatible with other
        // harnesses' skill packs. Each folder travels whole as ONE
        // §11.10 tree under skills/<name>. The bake knows the LAYOUT
        // only, never the format: no SKILL.md requirement, no
        // frontmatter reading — the convention is content's, taught by
        // the skills manual, so a seed skill and one downloaded at
        // runtime install by the same one store.
        const files = await readTreeFiles(path, "")
        if (files.length === 0) sourceFault(shown, "at least one file in a skill folder")
        out.push({ kind: "tree", key: keyOf([...segments, entry.name], shown), files })
      } else if (entry.name.endsWith(TREE_SUFFIX)) {
        const base = entry.name.slice(0, -TREE_SUFFIX.length)
        if (base.length === 0) sourceFault(shown, "a name before .tree")
        const files = await readTreeFiles(path, "")
        if (files.length === 0) sourceFault(shown, "at least one file in a .tree/ directory")
        out.push({ kind: "tree", key: keyOf([...segments, base], shown), files })
      } else if (segments.length === 1 && segments[0] === "tools") {
        const tool = await readTool(path, shown)
        out.push({ kind: "tool", key: keyOf([...segments, entry.name], shown), ...tool })
      } else {
        await readSources(path, [...segments, entry.name], out)
      }
    } else {
      const dot = entry.name.lastIndexOf(".")
      if (dot <= 0) sourceFault(shown, SOURCE_SHAPE)
      const base = entry.name.slice(0, dot)
      const ext = entry.name.slice(dot + 1)
      if (ext === "md") {
        out.push({ kind: "text", key: keyOf([...segments, base], shown), text: await readFile(path, "utf8") })
      } else if (ext === "json" || ext === "yaml" || ext === "yml") {
        const text = await readFile(path, "utf8")
        let value: JsonValue
        try {
          value = ext === "json" ? (JSON.parse(text) as JsonValue) : parseYaml(text)
        } catch (error) {
          return sourceFault(shown, `a valid ${ext === "json" ? "JSON" : "YAML"} document (${String(error).slice(0, 120)})`)
        }
        out.push({ kind: "json", key: keyOf([...segments, base], shown), value })
      } else {
        sourceFault(shown, SOURCE_SHAPE)
      }
    }
  }
}

/** The source tree read whole: entries in canonical key order, one
 * source per key — `foo.md` beside `foo.json` or `foo.tree/` is a
 * collision, refused loudly rather than shadowed. */
const loadSources = async (dir: string): Promise<readonly Source[]> => {
  const out: Source[] = []
  await readSources(dir, [], out)
  const byKey = new Map<StoreKey, Source>()
  for (const source of out) {
    if (byKey.has(source.key)) {
      throw fault("seed_source_invalid", { key: source.key, expected: "one source per key" })
    }
    byKey.set(source.key, source)
  }
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

const EMPTY_SNAPSHOT: RecordSnapshot = {
  block: () => undefined,
  blockIds: () => [],
  head: () => undefined,
  headsInNameOrder: () => [],
}

const contentBlock = (value: JsonValue): Block =>
  BlockClass.create({
    type: MESSAGE_TYPE,
    payload: {
      role: "system",
      parts: [typeof value === "string" ? { kind: "text", text: value } : { kind: "json", value }],
    },
    provenance: seedProvenance,
    parents: [],
  })

/** One admitted entry: the value in its taught spelling (§8.2 — a
 * digest link, or a descriptor whose `body` links), the blocks it
 * rides in on and the resolved entry block. */
type SeedEntry = Readonly<{ key: StoreKey; value: JsonValue; blocks: readonly Block[]; block: BlockId }>

export type BakedBundle = Readonly<{
  /** The §5.6 byte form — the only form boot consumes. */
  bytes: Bytes
  /** The genesis tip: the seed's content-addressed version. */
  tip: BlockId
  blocks: number
  blobs: number
}>

/**
 * Every entry passes THE ONE WRITE DOOR — `admitStoreWrite` with
 * machine provenance over a view holding the minted content — so the
 * bake and the store door cannot drift: the same canonicalization, the
 * same refusals, and a defective descriptor refuses at bake, never
 * booting an invisible tool. Systools never appear here — hardware
 * projects by default (§14.3), so the bundle carries only user content.
 */
export const bakeBundle = async (dir: string): Promise<BakedBundle> => {
  const sources = await loadSources(dir)
  const view = new StepView(EMPTY_SNAPSHOT)
  const blobBytes = new Map<BlobId, Bytes>()
  const entries: SeedEntry[] = []
  const admit = (key: StoreKey, value: JsonValue, blocks: readonly Block[]): void => {
    for (const block of blocks) view.addBlock(block)
    const write = admitStoreWrite(view, key, value, { provenance: seedProvenance })
    if (write.block === null) throw fault("seed_entry_invalid", { key }) // a seed entry is never a clear
    view.overlayKey(key, write.block) // §8.2: later entries may LINK this standing key
    entries.push({ key, value, blocks: [...blocks, ...write.minted], block: write.block })
  }
  for (const source of sources) {
    if (source.kind === "text" || source.kind === "json") {
      const content = contentBlock(source.kind === "text" ? source.text : source.value)
      admit(source.key, content.id as string, [content])
    } else if (source.kind === "tool") {
      const content = contentBlock(source.main)
      const value: JsonValue = isJsonObject(source.descriptor)
        ? { ...source.descriptor, body: content.id as string }
        : source.descriptor
      admit(source.key, value, [content])
    } else {
      const files: Block[] = []
      const pins: TreeEntry[] = []
      for (const file of source.files) {
        const blob = CODEC.blobId(file.bytes)
        blobBytes.set(blob, file.bytes)
        const descriptor = BlockClass.create({
          type: BLOB_TYPE,
          payload: { blob: blob as string, mediaType: mediaTypeOf(file.path, file.bytes), size: file.bytes.byteLength },
          provenance: seedProvenance,
          parents: [],
        })
        files.push(descriptor)
        pins.push({ path: file.path, block: descriptor.id })
      }
      const manifest = mintTree(pins)
      admit(source.key, manifest.id as string, [...files, manifest])
    }
  }

  const genesis = entries[0]
  if (genesis === undefined) {
    throw fault("seed_bundle_invalid", { expected: "at least one entry — an empty seed roots no chain" })
  }
  const chained: Block[] = []
  let tip: BlockId = genesis.block
  for (const entry of entries) {
    const pair = machineStorePair(
      tip,
      SEED_ENTRY_OP,
      { key: entry.key, value: entry.value },
      { block: entry.block },
      { key: entry.key, block: entry.block },
    )
    chained.push(...entry.blocks, pair.call, pair.result)
    tip = pair.tip
  }
  // §19.2/§9.4: genesis ends by establishing the Window boundary past
  // the whole setup, so boot plumbing never enters a composed window.
  const boundary = machineStorePair(
    tip,
    SEED_BOUNDARY_OP,
    { key: WINDOW_AFTER_KEY, value: tip },
    { block: tip },
    { key: WINDOW_AFTER_KEY, block: tip },
  )
  chained.push(boundary.call, boundary.result)

  const byId = new Map<BlockId, Block>(chained.map((block) => [block.id, block]))
  const read = (id: BlockId): Block | undefined => byId.get(id)
  const measure = measureBundle(read, [boundary.tip])
  if (measure.blocks !== byId.size) {
    // A baked block the closure cannot reach would vanish silently from
    // the byte form — refuse rather than emit a smaller bundle.
    throw fault("seed_bundle_invalid", { expected: `${byId.size} blocks reachable from the tip`, observed: measure.blocks })
  }
  const bytes = await encodeBundle(read, async (id) => blobBytes.get(id), [boundary.tip])
  return { bytes, tip: boundary.tip, blocks: measure.blocks, blobs: measure.blobs }
}
