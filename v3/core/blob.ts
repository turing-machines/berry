import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import { type BlobId, blobIdFromText } from "./codec.ts"

/**
 * Blob descriptor payload (§3). BlobStore bytes remain the source of truth;
 * `size` is a verified projection retained so descriptors do not fetch the
 * blob. BlobId has no intrinsic media type: the selected descriptor block
 * governs projection, never a BlobId-global metadata table.
 */
export type BlobRecord = Readonly<{
  blob: BlobId
  mediaType: string
  size: number
}>

const MEDIA_TYPE = /^[!-~]+\/[!-~]+$/
const MAX_MEDIA_TYPE = 256

/** The one media-type shape every declaration site validates against. */
export const isMediaType = (text: string): boolean => text.length <= MAX_MEDIA_TYPE && MEDIA_TYPE.test(text)

export const decodeBlobPayload = (payload: JsonValue): BlobRecord => {
  if (!isJsonObject(payload)) {
    throw fault("blob_payload_invalid", { expected: "{ blob, mediaType, size }", observed: typeof payload })
  }
  const keys = Object.keys(payload).sort()
  if (keys.join(",") !== "blob,mediaType,size") {
    throw fault("blob_payload_invalid", { expected: "{ blob, mediaType, size }", observed: keys })
  }
  const blob = payload["blob"]
  if (typeof blob !== "string") {
    throw fault("blob_payload_invalid", { field: "blob", expected: "BlobId", observed: typeof blob })
  }
  const mediaType = payload["mediaType"]
  if (typeof mediaType !== "string" || mediaType.length > MAX_MEDIA_TYPE || !MEDIA_TYPE.test(mediaType)) {
    throw fault("blob_payload_invalid", { field: "mediaType", expected: "type/subtype", observed: String(mediaType).slice(0, 80) })
  }
  const size = payload["size"]
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
    throw fault("blob_payload_invalid", { field: "size", expected: "non-negative safe integer", observed: String(size) })
  }
  return { blob: blobIdFromText(blob), mediaType, size }
}

export const encodeBlobPayload = (record: BlobRecord): JsonValue => ({
  blob: record.blob,
  mediaType: record.mediaType,
  size: record.size,
})
