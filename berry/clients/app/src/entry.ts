import type { WireBlock } from "../../../server/wire.ts"
import { mediaEssence } from "../../../server/wire.ts"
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
