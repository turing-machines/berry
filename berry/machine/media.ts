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
 * the next generation is continuing. Prepared landings ride behind it;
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
    try {
      return { text: utf8Strict.decode(bytes) }
    } catch {
      return undefined
    }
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
 * §10.3/§10.5: the prepared-input region — each landing materializes its
 * attachments one message level deep, the attachment shape (§3.6):
 * UTF-8 bytes as the materialized-blob view (the compact reference
 * carrying its text, independent of model modalities — a .txt attachment
 * must reach the pass answering it on a text-only model too), accepted
 * media as base64 parts. The pass answers these bytes, so these bytes
 * are what it sees.
 */
export const materializeLandings = async (
  read: (id: BlockId) => Block | undefined,
  landings: readonly Block[],
  unit: MediaReader["materializeUnit"],
): Promise<ReadonlyMap<string, readonly ProjectedPart[]>> => {
  const units = new Map<string, readonly ProjectedPart[]>()
  for (const landing of landings) {
    const message = decodeMessage(landing.payload)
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
    if (parts.length > 0) units.set(landing.id, parts)
  }
  return units
}

/** §10.4: Machine loads Prefix-addressed blob bytes before composition —
 * UTF-8 text only; what stays undecodable stays unset, and projectPrefix
 * faults it as `prefix_blob_not_text` (§9.2). */
export const loadPrefixBlobText = async (
  store: StoreView,
  read: (id: BlockId) => Block | undefined,
  blobBytes: (blob: BlobId) => Promise<Bytes | undefined>,
): Promise<ReadonlyMap<BlobId, string>> => {
  const blobText = new Map<BlobId, string>()
  for (const entry of inCanonicalKeyOrder(store)) {
    if (classifyKey(entry.key).kind !== "prefix") continue
    const block = read(entry.block)
    if (block === undefined || block.type !== BLOB_TYPE) continue
    const record = decodeBlobRecord(block.payload)
    const bytes = await blobBytes(record.blob)
    if (bytes === undefined) throw fault("blob_bytes_missing", { blob: record.blob })
    try {
      blobText.set(record.blob, utf8Strict.decode(bytes))
    } catch {
      // stays unset: projectPrefix faults it as prefix_blob_not_text (§9.2)
    }
  }
  return blobText
}
