import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlobId } from "./codec.ts"
import { blobIdFromText } from "./codec.ts"

/**
 * The `blob` payload family (§3.6-7): media are bytes in BlobStore,
 * described by this block. `BlobId` identifies bytes only; the media type
 * lives here, two descriptors may describe one BlobId differently, and
 * `size` is a verified projection of the bytes.
 */
export type BlobRecord = Readonly<{
  blob: BlobId
  mediaType: string
  size: number
}>

export const MAX_MEDIA_TYPE = 200

export const decodeBlobRecord = (payload: JsonValue): BlobRecord => {
  if (isJsonObject(payload)) {
    const keys = Object.keys(payload).sort()
    const mediaType = payload["mediaType"]
    const size = payload["size"]
    if (
      keys.length === 3 &&
      keys[0] === "blob" &&
      keys[1] === "mediaType" &&
      keys[2] === "size" &&
      typeof payload["blob"] === "string" &&
      typeof mediaType === "string" &&
      mediaType.length > 0 &&
      mediaType.length <= MAX_MEDIA_TYPE &&
      typeof size === "number" &&
      Number.isSafeInteger(size) &&
      size >= 0
    ) {
      return { blob: blobIdFromText(payload["blob"]), mediaType, size }
    }
  }
  throw fault("blob_record_invalid", {
    expected: "{ blob, mediaType, size: non-negative integer }",
    observed: typeof payload,
  })
}

/** Admission rejects a size mismatch (§3.7): the descriptor claims, the
 * bytes decide. */
export const verifyBlobRecordSize = (record: BlobRecord, byteLength: number): void => {
  if (record.size !== byteLength) {
    throw fault("blob_size_mismatch", { blob: record.blob, expected: byteLength, observed: record.size })
  }
}
