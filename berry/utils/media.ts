import { encodeBase64 } from "./base64.ts"
const MEDIA_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/

export const extension = (mediaType: string): string => {
  const known: Readonly<Record<string, string>> = {
    "application/pdf": "pdf", "audio/mpeg": "mp3", "audio/mp4": "m4a",
    "audio/wav": "wav", "audio/x-wav": "wav", "image/jpeg": "jpg", "image/png": "png", "video/mp4": "mp4",
  }
  return known[mediaType] ?? mediaType.split("/")[1]?.replace(/[^a-zA-Z0-9]/g, "") ?? "bin"
}

export const dataUrl = (part: Readonly<{ data: Uint8Array; mediaType: string }>): string =>
  `data:${part.mediaType};base64,${encodeBase64(part.data)}`

export const mediaType = (value: string): string => {
  if (!MEDIA_TYPE.test(value)) throw new Error(`invalid media type: ${value}`)
  return value
}
