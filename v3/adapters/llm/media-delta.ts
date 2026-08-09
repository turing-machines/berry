import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"

/**
 * Model-generated media in provider stream deltas. OpenRouter delivers
 * generated images as base64 data URLs — either `delta.images[]` entries or
 * `image_url` parts inside a rich content array. Dropping them would mask
 * the model's output with an empty success; anything that is not a data URL
 * is not media we can land and is left to the text channel.
 */
export type DeltaMedia = Readonly<{ mediaType: string; bytes: Uint8Array }>

const DATA_URL = /^data:([!-~]+\/[!-~]+);base64,([A-Za-z0-9+/=]+)$/

export const mediaFromDataUrl = (url: string): DeltaMedia | undefined => {
  const match = DATA_URL.exec(url)
  if (match === null) return undefined
  try {
    return { mediaType: match[1]!, bytes: new Uint8Array(Buffer.from(match[2]!, "base64")) }
  } catch {
    return undefined
  }
}

const urlOf = (entry: JsonValue): string | undefined => {
  if (!isJsonObject(entry)) return undefined
  if (typeof entry["url"] === "string") return entry["url"]
  const nested = entry["image_url"]
  if (isJsonObject(nested) && typeof nested["url"] === "string") return nested["url"]
  return undefined
}

export const mediaFromDelta = (delta: Readonly<{ [k: string]: unknown }>): readonly DeltaMedia[] => {
  const media: DeltaMedia[] = []
  const candidates: JsonValue[] = []
  if (Array.isArray(delta["images"])) candidates.push(...(delta["images"] as JsonValue[]))
  if (Array.isArray(delta["content"])) {
    for (const part of delta["content"] as JsonValue[]) {
      if (isJsonObject(part) && part["type"] === "image_url") candidates.push(part)
    }
  }
  for (const candidate of candidates) {
    const url = urlOf(candidate)
    if (url === undefined) continue
    const parsed = mediaFromDataUrl(url)
    if (parsed !== undefined) media.push(parsed)
  }
  return media
}
