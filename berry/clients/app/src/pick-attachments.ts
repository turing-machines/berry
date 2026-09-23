import { encodeBase64 } from "../../../utils/base64.ts"
import { fileMediaType } from "../../../utils/media.ts"
import type { DraftAttachment } from "./presentation-types.ts"

export const ATTACHMENT_BYTES = 8 * 1024 * 1024
export const ATTACHMENT_TOTAL_BYTES = 16 * 1024 * 1024
export const ATTACHMENT_COUNT = 8
export const ATTACHMENT_HINT = "Up to 8 files · 8 MB each · 16 MB total"

type Picked = Readonly<{ uri: string; name: string; size?: number; mimeType?: string }>
type Files = Readonly<{ readFile(uri: string, maximum: number): Promise<ArrayBuffer>; releaseFile(uri: string): void }>
const uris = new WeakMap<DraftAttachment, string>()
/** The draft's own bytes as a picture's source, one string an attachment: a picture drawn from them needs no network,
 * and a source handed again unchanged is not sent to the platform anew. */
export const draftUri = (file: DraftAttachment): string => {
  const held = uris.get(file)
  if (held !== undefined) return held
  const uri = `data:${file.mediaType};base64,${file.data}`
  uris.set(file, uri)
  return uri
}
const decodedSize = (data: string): number => Math.floor(data.length * 3 / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0)

export function checkAttachmentSelection(assets: readonly Picked[], held: readonly DraftAttachment[]): void {
  if (assets.length + held.length > ATTACHMENT_COUNT) throw new Error("Choose up to 8 files at a time.")
  let total = held.reduce((size, file) => size + decodedSize(file.data), 0)
  for (const asset of assets) {
    if (asset.size === undefined || !Number.isSafeInteger(asset.size) || asset.size < 0) throw new Error(`Could not check the size of “${asset.name}”. Try saving it to your device first.`)
    if (asset.size > ATTACHMENT_BYTES) throw new Error(`“${asset.name}” is too large. Choose a file under 8 MB.`)
    total += asset.size
  }
  if (total > ATTACHMENT_TOTAL_BYTES) throw new Error("These files are too large together. Keep the total under 16 MB.")
}

/** Check the whole selection before reading; consume one bounded file at a time and release every picker URI. */
export async function pickAttachments(assets: readonly Picked[], held: readonly DraftAttachment[], files: Files, current: () => boolean): Promise<DraftAttachment[]> {
  try {
    checkAttachmentSelection(assets, held)
    const result: DraftAttachment[] = []
    for (const asset of assets) {
      if (!current()) return []
      const bytes = new Uint8Array(await files.readFile(asset.uri, ATTACHMENT_BYTES))
      if (bytes.length !== asset.size) throw new Error(`“${asset.name}” changed while opening. Choose it again.`)
      if (!current()) return []
      result.push({ name: asset.name, mediaType: fileMediaType(bytes, asset.name, asset.mimeType), data: encodeBase64(bytes) })
    }
    return result
  } finally { for (const asset of assets) files.releaseFile(asset.uri) }
}
