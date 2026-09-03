import type { WireBlock, WireContent } from "../../../server/wire.ts"
import { mediaEssence, wireContent } from "../../../server/wire.ts"
import { spell } from "./address.ts"
import type { MediaRef } from "./api.ts"
import { recordOf } from "./record.ts"

/** The React-free display projection of one addressed graph value. */
export type AttachmentKind = "image" | "video" | "audio" | "pdf" | "document" | "tree"

export type TreeChild = Readonly<{ name: string; block: string }>

export type AttachmentEntry = Readonly<{
  block: string
  kind: AttachmentKind
  mediaType?: string
  size?: number
  name: string
  meta: string
  uri?: string
  download?: string
  exportUrl?: string
  children?: readonly TreeChild[]
}>

export type ArtifactRoads = Readonly<{
  payload: (block: string) => string
  bundle: (root: string) => string
}>

export const attachmentKindOf = (mediaType: string): Exclude<AttachmentKind, "tree"> => {
  const base = mediaEssence(mediaType)
  if (base.startsWith("image/")) return "image"
  if (base.startsWith("video/")) return "video"
  if (base.startsWith("audio/")) return "audio"
  if (base === "application/pdf") return "pdf"
  return "document"
}

/** A name's two halves: the directory (with its slash) and the file name
 * — the chip shows the file name whole and lets the directory give way. */
export const nameHalves = (name: string): Readonly<{ directory: string; base: string }> => {
  const slash = name.lastIndexOf("/")
  return slash < 0 ? { directory: "", base: name } : { directory: name.slice(0, slash + 1), base: name.slice(slash + 1) }
}

export const sizeLabel = (size: number | undefined): string => {
  if (size === undefined) return ""
  if (size < 1024) return `${size} B`
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(size < 10240 ? 1 : 0)} KB`
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MB`
  return `${(size / 1024 ** 3).toFixed(2)} GB`
}

export const treeChildren = (block: WireBlock): readonly TreeChild[] | undefined => {
  if (block.body.kind !== "data") return undefined
  const content = block.body.content
  const manifest = content[0]
  if (manifest?.kind !== "json") return undefined
  const labels = recordOf(manifest.value)?.["tree"]
  if (!Array.isArray(labels) || labels.length !== content.length - 1 || labels.some((label) => typeof label !== "string" || label === "")) return undefined
  const children: TreeChild[] = []
  const seen = new Set<string>()
  for (const [at, label] of labels.entries()) {
    if (seen.has(label as string) || (at > 0 && (labels[at - 1] as string) > (label as string))) return undefined
    seen.add(label as string)
    const part = content[at + 1]
    if (part?.kind !== "block") return undefined
    children.push({ name: label as string, block: part.block })
  }
  const parents = children.flatMap((child, at) => children.findIndex((held) => held.block === child.block) === at ? [child.block] : [])
  if (parents.length !== block.parents.length || parents.some((parent, at) => parent !== block.parents[at])) return undefined
  return children
}

export const entryOfBlock = (block: WireBlock, name: string | undefined, roads: ArtifactRoads): AttachmentEntry | undefined => {
  if (block.body.kind === "bytes") {
    const kind = attachmentKindOf(block.body.mediaType)
    const shown = name ?? block.body.mediaType
    const uri = roads.payload(block.id)
    return {
      block: block.id,
      kind,
      mediaType: block.body.mediaType,
      size: block.body.size,
      name: shown,
      meta: `${sizeLabel(block.body.size)} · ${block.body.mediaType}`,
      uri,
      download: uri,
    }
  }
  if (block.body.kind !== "data") return undefined
  const children = treeChildren(block)
  if (children === undefined) return undefined
  const count = children.length
  return {
    block: block.id,
    kind: "tree",
    name: name ?? "Folder",
    meta: `${count} ${count === 1 ? "entry" : "entries"} · tree`,
    children,
    exportUrl: roads.bundle(block.id),
  }
}

/** Typed references and the page's descriptor aperture project to entries.
 * Unknown references stay visible as identities instead of disappearing. */
export const entriesOf = (
  refs: readonly MediaRef[],
  descriptors: ReadonlyMap<string, WireBlock>,
  roads: ArtifactRoads,
): readonly AttachmentEntry[] => refs.map((ref) => {
  const block = descriptors.get(ref.block)
  const entry = block === undefined ? undefined : entryOfBlock(block, ref.name, roads)
  return entry ?? {
    block: ref.block,
    kind: "document",
    name: ref.name ?? "Block",
    meta: "graph value",
    exportUrl: roads.bundle(ref.block),
  }
})

/**
 * THE ADDRESS FACE (§13): one address, one chip — a glyph and a name that
 * are the record's fold of what the address names, the way a file's icon
 * is its type's and not the window's. The table below is the ONE
 * classification every surface draws an address through: the feed's
 * prose, a tool card, the state panel, the memory screen. A surface never
 * asks "what is this address" itself; it hands the address here and
 * receives the face and, through the shell's one opener, the value's own
 * reader. An address the page has not served yet wears its spelling
 * until the record is read; an address the record does not hold stays a
 * spelling for good.
 */
export type FaceKind = AttachmentKind | "sequence" | "note" | "declaration" | "word" | "answer" | "frame" | "terminal" | "result" | "return" | "address"

export type AddressFace = Readonly<{
  address: string
  kind: FaceKind
  /** the one glyph of the kind — a unicode character, so the woven
   * markdown and the native text draw the same face */
  glyph: string
  name: string
  meta: string
  /** a presentable value's entry — the reader's road */
  entry?: AttachmentEntry
}>

export const FACE_GLYPHS: Readonly<Record<FaceKind, string>> = {
  image: "\u{1F5BC}",
  video: "\u25B6",
  audio: "\u266A",
  pdf: "\u{1F4C4}",
  document: "\u2261",
  tree: "\u{1F4C1}",
  sequence: "\u22EF",
  note: "\u270E",
  declaration: "\u2699",
  word: "\u{1F4AC}",
  answer: "\u2726",
  frame: "\u2442",
  terminal: "\u26D4",
  result: "\u2691",
  return: "\u21A9",
  address: "#",
}

/** The first words of a content, one line, bounded — a note's or an
 * answer's own name when nothing names it. */
const firstWords = (content: WireContent, chars = 48): string => {
  const words = content.flatMap((part) => (part.kind === "text" || part.kind === "quote" ? [part.text] : [])).join(" ").replace(/\s+/g, " ").trim()
  return words.length > chars ? `${words.slice(0, chars - 1)}\u2026` : words
}

export const faceOf = (address: string, block: WireBlock | undefined, name: string | undefined, roads: ArtifactRoads): AddressFace => {
  const face = (kind: FaceKind, shown: string, meta: string, entry?: AttachmentEntry): AddressFace =>
    ({ address, kind, glyph: FACE_GLYPHS[kind], name: shown, meta, ...(entry === undefined ? {} : { entry }) })
  if (block === undefined) return face("address", name ?? spell(address), "")
  const body = block.body
  if (body.kind === "bytes" || body.kind === "data") {
    const entry = entryOfBlock(block, name, roads)
    if (entry !== undefined) return face(entry.kind, entry.name, entry.meta, entry)
  }
  if (body.kind === "data") {
    const manifest = body.content[0]
    const record = manifest?.kind === "json" ? recordOf(manifest.value) : undefined
    if (record?.["sequence"] === true) return face("sequence", name ?? "sequence", `${body.content.length - 1} items`)
    if (typeof record?.["system"] === "string" && typeof record["namespace"] === "string" && typeof record["tools"] === "string") {
      return face("declaration", name ?? `declaration \u00B7 ${typeof record["model"] === "string" ? record["model"] : "machine"}`, "the root declaration")
    }
    const words = firstWords(body.content)
    return face("note", name ?? (words === "" ? "note" : words), "stored value")
  }
  if (body.kind === "input") {
    const who = block.provenance === "world" ? "word" : block.provenance === "process" ? "process event" : block.provenance === "monitor" ? "monitor word" : `${block.provenance} word`
    const words = firstWords(body.content)
    return face("word", name ?? (words === "" ? who : words), who)
  }
  if (body.kind === "output") {
    const first = body.items[0]
    const record = first?.kind === "json" ? recordOf(first.value) : undefined
    if (block.provenance === "processor" && record?.["fork"] !== undefined) return face("frame", name ?? "frame", "a forked frame's entry")
    if (body.status !== "completed") {
      const code = recordOf(record?.["error"])?.["code"]
      return face("terminal", name ?? `${body.status}${typeof code === "string" ? ` \u00B7 ${code}` : ""}`, "a terminal output")
    }
    const words = firstWords(wireContent(body.items))
    return face("answer", name ?? (words === "" ? "answer" : words), `${block.provenance} answer`)
  }
  if (body.kind !== "result") return face("address", name ?? spell(address), "") // a payload always answered above
  if (body.call === undefined) return face("return", name ?? "returned head", "a frame's return")
  const receipt = body.content[0]
  const record = receipt?.kind === "json" ? recordOf(receipt.value) : undefined
  const code = recordOf(record?.["error"])?.["code"]
  return face("result", name ?? (record?.["ok"] === false ? `refused \u00B7 ${typeof code === "string" ? code : "fault"}` : "result"), "a tool's result")
}
