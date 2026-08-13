import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, MESSAGE_TYPE } from "../core/block.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import { decodeMessage } from "../core/message.ts"
import type { StoreView } from "../core/store.ts"
import { classifyKey, inCanonicalKeyOrder } from "../core/store.ts"
import type { MediaPart, ProjectedPart } from "../ports/model.ts"
import { exposedMediaDescriptors, projectReference } from "../mmi/result-render.ts"

/**
 * The §10.3/§10.5 media decision — which bytes load, in which window
 * regions, under what budget, with which skip notice — extracted from
 * the composer as a part beside it (§16.2). The composer supplies
 * readers; this module decides.
 */

const utf8Strict = new TextDecoder("utf-8", { fatal: true })

/** §10.5: the default bound on one materialized media unit — roughly a
 * provider request ceiling; composition overrides via StepParts. */
export const DEFAULT_MEDIA_BUDGET_BYTES = 20 * 1024 * 1024

/** §10.5: the window's LEFTOVER budget in the composition's own chars —
 * ONE pool every text-materialization lane draws from (prefix blob
 * text as standing content first, then the §10.3 live regions), priced
 * by the same measure that cuts the window. Text the model receives is
 * window content wherever it came from: a live child fetched a 4.5 MB
 * page, the bytes rode into the request through the media BYTE gate
 * while the §9.5 wall measured the result's 300-char envelope, and the
 * pass burned at the provider's own wall — the caller read provider
 * prose, confabulated an inheritance diagnosis and cleared its own
 * seed instruction. The pool makes that request unrepresentable. */
export type TextPool = { remaining: number }

/** §10.5: do the declared modalities accept these bytes as model input?
 * No modalities means a text-only model — nothing materializes. */
export const mediaAccepted = (modalities: readonly string[] | undefined, mediaType: string): boolean => {
  if (modalities === undefined) return false
  const observed = mediaType.toLowerCase().split(";")[0]?.trim() ?? ""
  return modalities.some((pattern) => {
    const claim = pattern.toLowerCase().trim()
    if (claim === observed) return true
    return claim.endsWith("/*") && observed.startsWith(claim.slice(0, -1))
  })
}

/** The one byte→base64 encoding of a MediaPart's `data`. Core requires
 * node (§20), so the host encoder is the only branch. */
export const bytesToBase64 = (bytes: Bytes): string => Buffer.from(bytes).toString("base64")

/** The trailing exchange (§10.3/§10.15): the NEWEST settlement batch the
 * window ends with — its results, then its contiguous calls — the pass
 * the next generation is continuing. Prepared deliveries ride behind it;
 * anything older is history. A result met after the calls answers the
 * previous batch (two consecutive call-only passes are two batches, and
 * the older one's carry must never return for the newer), so the walk
 * stops there. */
export const trailingExchange = (blocks: readonly Block[]): Readonly<{ firstCall: BlockId | undefined; results: readonly Block[] }> => {
  let firstCall: BlockId | undefined
  const results: Block[] = []
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]
    if (block === undefined || block.type !== MESSAGE_TYPE) break
    const role = decodeMessage(block.payload).role
    if (role === "user" && firstCall === undefined && results.length === 0) continue
    if (role === "tool_call") {
      firstCall = block.id
      continue
    }
    if (role === "tool_result") {
      if (firstCall !== undefined) break // §10.15: that result belongs to the previous batch
      results.push(block)
      continue
    }
    break
  }
  return { firstCall, results }
}

export type MediaUnit = Readonly<{ text: string }> | Readonly<{ media: MediaPart }>

export type MediaReader = Readonly<{
  /** §10.3/§10.5: the one reader of a live-region blob unit — accepted
   * bytes as one media part, UTF-8 bytes as text, anything else stays
   * the compact descriptor, never a guess; an over-budget skip states
   * itself as a context notice instead of degrading silently. */
  materializeUnit: (descriptor: Block) => Promise<MediaUnit | undefined>
  /** The skip notices the decisions above accumulated (§14.5). */
  notices: () => readonly Fault[]
}>

export const mediaReader = (
  parts: Readonly<{
    modalities: readonly string[] | undefined
    budgetBytes: number
    /** §10.5: the shared window pool text units draw from; absent
     * reads unbounded (directly constructed test parts). */
    textPool?: TextPool
    blobBytes: (blob: BlobId) => Promise<Bytes | undefined>
  }>,
): MediaReader => {
  const notices: Fault[] = []
  /** §10.5: accepted bytes as one transient media part beside the
   * compact reference — the adapter's declared modalities gate it. */
  const materializeMedia = (descriptor: Block, bytes: Bytes): MediaPart | undefined => {
    const record = decodeBlobRecord(descriptor.payload)
    if (!mediaAccepted(parts.modalities, record.mediaType)) return undefined
    const data = descriptor.provenance.data
    const name = isJsonObject(data) && typeof data["name"] === "string" ? data["name"] : undefined
    return { kind: "media", mediaType: record.mediaType, data: bytesToBase64(bytes), ...(name === undefined ? {} : { name }) }
  }
  const materializeUnit = async (descriptor: Block): Promise<MediaUnit | undefined> => {
    const record = decodeBlobRecord(descriptor.payload)
    if (record.size > parts.budgetBytes) {
      notices.push({
        code: "media_over_budget",
        detail: {
          block: descriptor.id,
          mediaType: record.mediaType,
          size: record.size,
          budget: parts.budgetBytes,
          mend: "the descriptor stays compact; a program can split or transform the bytes",
        },
      })
      return undefined
    }
    const bytes = await parts.blobBytes(record.blob)
    if (bytes === undefined) throw fault("blob_bytes_missing", { blob: record.blob })
    const media = materializeMedia(descriptor, bytes)
    if (media !== undefined) return { media }
    let text: string
    try {
      text = utf8Strict.decode(bytes)
    } catch {
      // §10.5: the modality skip STATES itself — a projected descriptor
      // looks the same whether or not media rode beside it, so silence
      // here is invisible state: a live line's image-only model, handed
      // a pdf its modalities did not accept, was told nothing and
      // text-mined garbled watermark prose off the bench while the
      // §10.3 transform road (pages as images) stood untaught.
      notices.push({
        code: "media_unaccepted",
        detail: {
          block: descriptor.id,
          mediaType: record.mediaType,
          size: record.size,
          modalities: [...(parts.modalities ?? [])],
          mend: "these bytes do not reach this pass's model — a program can transform them into an accepted type (pages or frames as images, excerpts as text) and pin the results as typed blocks",
        },
      })
      return undefined
    }
    // §10.5: materialized text pays the WINDOW budget — an over-pool
    // unit stays the compact descriptor, and the notice teaches the
    // paging road at the point of use.
    if (parts.textPool !== undefined && text.length > parts.textPool.remaining) {
      notices.push({
        code: "text_over_window",
        detail: {
          block: descriptor.id,
          mediaType: record.mediaType,
          chars: text.length,
          window: parts.textPool.remaining,
          mend: "the bytes stand whole at this block — put them on the bench by pointer (write_file with content set to this block id), then read_file pages them; carry a distilled note forward, never the whole body",
        },
      })
      return undefined
    }
    if (parts.textPool !== undefined) parts.textPool.remaining -= text.length
    return { text }
  }
  return { materializeUnit, notices: () => [...notices] }
}

/**
 * §10.3/§10.15: the trailing exchange region — the continued pass reads
 * its own fresh output whole: every blob part a trailing result pins
 * materializes (a sys_load's target is one such part, a tool's
 * oversized output another) — UTF-8 text keyed by blob for the result
 * renderer, other accepted bytes as media keyed by result block.
 * Everything older stays compact and carries nothing. The narrower
 * sys_load-only reading died on a live line: the §11.7 inline ceiling
 * sent three fresh 8.7 KB search results to the blob store, the reading
 * pass saw only compact descriptors, and a report silently built on two
 * of five searches.
 */
export const materializeTrailing = async (
  read: (id: BlockId) => Block | undefined,
  results: readonly Block[],
  unit: MediaReader["materializeUnit"],
): Promise<Readonly<{ blobText: ReadonlyMap<BlobId, string>; media: ReadonlyMap<string, readonly MediaPart[]> }>> => {
  const blobText = new Map<BlobId, string>()
  const media = new Map<string, MediaPart[]>()
  for (const result of results) {
    const message = decodeMessage(result.payload)
    if (message.role !== "tool_result") continue
    const parts: JsonValue = message.status === "ok" ? (message.extension["parts"] ?? null) : ((message.parts ?? null) as unknown as JsonValue)
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      if (!isJsonObject(part) || part["kind"] !== "block" || typeof part["block"] !== "string") continue
      const target = read(part["block"] as BlockId)
      if (target === undefined || target.type !== BLOB_TYPE) continue
      const materialized = await unit(target)
      if (materialized === undefined) continue
      if ("text" in materialized) blobText.set(decodeBlobRecord(target.payload).blob, materialized.text)
      else media.set(result.id, [...(media.get(result.id) ?? []), materialized.media])
    }
  }
  return { blobText, media }
}

/**
 * §10.3/§10.5: the prepared-input region — each delivery materializes its
 * attachments one message level deep, the attachment shape (§3.6):
 * UTF-8 bytes as the materialized-blob view (the compact reference
 * carrying its text, independent of model modalities — a .txt attachment
 * must reach the pass answering it on a text-only model too), accepted
 * media as base64 parts. The pass answers these bytes, so these bytes
 * are what it sees.
 */
export const materializeDeliveries = async (
  read: (id: BlockId) => Block | undefined,
  deliveries: readonly Block[],
  unit: MediaReader["materializeUnit"],
): Promise<ReadonlyMap<string, readonly ProjectedPart[]>> => {
  const units = new Map<string, readonly ProjectedPart[]>()
  for (const delivery of deliveries) {
    const message = decodeMessage(delivery.payload)
    if (message.role === "tool_call" || message.role === "tool_result") continue
    const parts: ProjectedPart[] = []
    for (const descriptor of exposedMediaDescriptors(read, message.parts)) {
      const materialized = await unit(descriptor)
      if (materialized === undefined) continue
      if ("text" in materialized) {
        const reference = projectReference(read, descriptor.id)
        parts.push({
          kind: "json",
          value: isJsonObject(reference) ? { ...reference, text: materialized.text } : { block: descriptor.id, text: materialized.text },
        })
      } else {
        parts.push(materialized.media)
      }
    }
    if (parts.length > 0) units.set(delivery.id, parts)
  }
  return units
}

/** §10.4/§10.5: Machine loads Prefix-addressed blob bytes before
 * composition (UTF-8 text only; what stays undecodable stays unset and
 * projectPrefix faults it as `prefix_blob_not_text`, §9.2) — and
 * PRICES every prefix entry into the window pool, blob text by its
 * decoded chars, a literal entry by the composition's own measure of
 * its block. Standing text draws the pool first — standing before
 * incidental — and an entry that cannot fit is SKIPPED with a stated
 * notice, never a composition fault: a head must keep its passes to
 * mend its own store, and never carry an unmeasured megabyte to the
 * provider's wall. */
export const pricePrefix = async (
  store: StoreView,
  read: (id: BlockId) => Block | undefined,
  blobBytes: (blob: BlobId) => Promise<Bytes | undefined>,
  textPool?: TextPool,
  sizeOf?: (block: Block) => number,
): Promise<Readonly<{ blobText: ReadonlyMap<BlobId, string>; skipped: ReadonlySet<string>; notices: readonly Fault[] }>> => {
  const blobText = new Map<BlobId, string>()
  const skipped = new Set<string>()
  const notices: Fault[] = []
  const refuse = (key: string, block: BlockId, chars: number): void => {
    skipped.add(key)
    notices.push({
      code: "prefix_over_window",
      detail: {
        key,
        block,
        chars,
        window: textPool?.remaining ?? 0,
        mend: "the standing entry exceeds the window — store a distilled note under the key (or clear it); the full content stays addressable at its block",
      },
    })
  }
  for (const entry of inCanonicalKeyOrder(store)) {
    if (classifyKey(entry.key).kind !== "prefix") continue
    const block = read(entry.block)
    if (block === undefined) continue // projection faults block_unknown
    if (block.type === BLOB_TYPE) {
      const record = decodeBlobRecord(block.payload)
      const bytes = await blobBytes(record.blob)
      if (bytes === undefined) throw fault("blob_bytes_missing", { blob: record.blob })
      let text: string
      try {
        text = utf8Strict.decode(bytes)
      } catch {
        continue // stays unset: projectPrefix faults it as prefix_blob_not_text (§9.2)
      }
      if (textPool !== undefined && text.length > textPool.remaining) {
        refuse(entry.key as string, entry.block, text.length)
        continue
      }
      if (textPool !== undefined) textPool.remaining -= text.length
      blobText.set(record.blob, text)
      continue
    }
    // a literal entry projects its block's own parts — priced by the
    // same measure that cuts the window (§9.5)
    const chars = sizeOf?.(block) ?? 0
    if (textPool !== undefined && chars > textPool.remaining) {
      refuse(entry.key as string, entry.block, chars)
      continue
    }
    if (textPool !== undefined) textPool.remaining -= chars
  }
  return { blobText, skipped, notices }
}
