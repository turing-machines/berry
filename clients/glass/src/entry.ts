import { type AttachmentView, type ClosureRootView } from "./feed.ts"
import { mediaKindOf, type MediaKind } from "./reading.ts"

/**
 * THE DISPLAY MODEL of an addressed artifact — the ONE entry shape
 * every seat draws from (feed gallery, composer strip, viewer, dock
 * pane, restored arrangement) and the pure builders that project feed
 * facts into it. React-free so the model witnesses without a browser;
 * the drawing lives in attachments.tsx. This module hides one
 * decision: what a shown artifact's entry IS — the shape once lived
 * twice (a `FileEntry` copy in the pane model) and the copies drifted
 * by luck alone.
 */

/** The one runtime spelling of the file-entry kinds — the pane
 * reader's admission list and the type derive from it, so the union
 * can never drift from the validation. */
export const FILE_KINDS = ["image", "video", "audio", "pdf", "file", "page"] as const satisfies readonly (MediaKind | "page")[]

export type FileKind = (typeof FILE_KINDS)[number]

export type FileEntry = Readonly<{
  kind: FileKind
  key: string
  name: string
  meta: string
  mediaType?: string
  uri?: string
  /** The byte road — what a new tab or a download shows. */
  open?: string
  /** §12.4: THE READER's road — the door's one source gesture
   * (`face=source`), total over blocks; never a hardwired byte
   * address (a Raw face once asked /bytes for a message and read
   * a bare 400). A restored pane keeps it, or the reading column
   * degrades to an identity card. */
  read?: string
  block?: string
}>

export type ClosureEntry = Readonly<{
  kind: "closure"
  key: string
  name: string
  meta: string
  blocks: number
  present?: number
  roots: readonly ClosureRootView[]
  exportUrl?: string
}>

export type GalleryEntry = FileEntry | ClosureEntry

/** A draft attachment in the composer: glass state until the send. The
 * picked file rides along so a failed upload can retry without repicking. */
export type StagedAttachment = Readonly<{
  id: string
  name: string
  mediaType: string
  size: number
  status: "uploading" | "ready" | "failed"
  fault?: string
  blob?: string
  closure?: Readonly<{ blocks: number; roots: readonly string[] }>
  previewUrl?: string
  file?: unknown
}>

export const formatSize = (size: number): string => {
  if (size < 1024) return `${size} B`
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(size < 100 * 1024 ? 1 : 0)} KB`
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MB`
  return `${(size / 1024 ** 3).toFixed(1)} GB`
}

const rootsMeta = (count: number): string => `${count} ${count === 1 ? "root" : "roots"}`

/** Landed attachments (feed) → display entries. URLs come from the API
 * seam so this module never knows the server address. */
export const entriesOfViews = (
  views: readonly AttachmentView[],
  bytesUrl: (block: string) => string,
  closureUrl: (roots: readonly string[]) => string,
  pageUrl?: (block: string) => string,
  pageSourceUrl?: (block: string) => string,
): readonly GalleryEntry[] =>
  views.map((view, at): GalleryEntry => {
    if (view.kind === "closure") {
      return {
        kind: "closure" as const,
        key: `closure-${at}`,
        name: "Bundle",
        meta: `${view.blocks} blocks · ${rootsMeta(view.roots.length)}`,
        blocks: view.blocks,
        ...(view.present === undefined ? {} : { present: view.present }),
        roots: view.roots,
        ...(view.roots.length === 0 ? {} : { exportUrl: closureUrl(view.roots.map((root) => root.id)) }),
      }
    }
    if (view.kind === "tree") {
      return {
        kind: "page" as const,
        key: `${view.block}-${at}`,
        name: view.name,
        meta: `${view.files} ${view.files === 1 ? "file" : "files"} · tree`,
        // §12.2: the frame door decides any presentable block's road —
        // a manifest opens at its tree origin through the one redirect,
        // and its source is its own manifest at the door's source face.
        ...(pageUrl === undefined ? {} : { uri: pageUrl(view.block) }),
        ...(pageSourceUrl === undefined ? {} : { read: pageSourceUrl(view.block) }),
        block: view.block,
      }
    }
    const kind = mediaKindOf(view.mediaType)
    return {
      kind,
      key: `${view.block}-${at}`,
      name: view.name ?? view.mediaType,
      meta: `${formatSize(view.size)} · ${view.mediaType}`,
      mediaType: view.mediaType,
      // §12.4: a media file's uri is the byte road the substrate draws
      // from; the READER rides the door's source gesture, never the
      // byte address — and an html file is evidence, no live uri here.
      uri: bytesUrl(view.block),
      open: bytesUrl(view.block),
      ...(pageSourceUrl === undefined ? {} : { read: pageSourceUrl(view.block) }),
      block: view.block,
    }
  })

/** §12.4: a presentation row's entry — the named block opens live
 * through the frame door, which decides its road; its source rides the
 * door's own source face (§12.2 — a blob's bytes and an immediate
 * page's words alike, never a hardwired byte address). Built here
 * beside the other entry builders, so no pane assembles the shape
 * by hand. */
export const entryOfPresentation = (
  name: string,
  block: string,
  pageUrl: (block: string) => string,
  pageSourceUrl: (block: string) => string,
): GalleryEntry => ({
  kind: "page",
  key: block,
  name,
  meta: "live",
  uri: pageUrl(block),
  // A presentation may be message-backed (§12.1 immediate) — it has no
  // byte road; a new tab shows the page itself, the READER its source.
  open: pageUrl(block),
  read: pageSourceUrl(block),
  block,
})

/** Staged and pending attachments → the same display entries, previews
 * riding as local object URLs until the record serves the bytes. */
export const entriesOfStaged = (staged: readonly StagedAttachment[]): readonly GalleryEntry[] =>
  staged.map((entry) =>
    entry.closure !== undefined
      ? {
          kind: "closure" as const,
          key: entry.id,
          name: "Bundle",
          meta: `${entry.closure.blocks} blocks · ${rootsMeta(entry.closure.roots.length)}`,
          blocks: entry.closure.blocks,
          roots: entry.closure.roots.map((id) => ({ id })),
        }
      : {
          kind: mediaKindOf(entry.mediaType),
          key: entry.id,
          name: entry.name,
          meta: `${formatSize(entry.size)} · ${entry.mediaType}`,
          mediaType: entry.mediaType,
          ...(entry.previewUrl === undefined ? {} : { uri: entry.previewUrl }),
        },
  )
