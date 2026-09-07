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

const SIGNATURES: readonly (readonly [string, readonly number[], number])[] = [
  ["image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0],
  ["image/jpeg", [0xff, 0xd8, 0xff], 0],
  ["image/gif", [0x47, 0x49, 0x46, 0x38], 0],
  ["image/webp", [0x57, 0x45, 0x42, 0x50], 8],
  ["image/bmp", [0x42, 0x4d], 0],
]

/** The image type a byte sequence declares by its own signature (file(1)'s law), or nothing. */
export const imageType = (bytes: Uint8Array): string | undefined => {
  for (const [type, signature, at] of SIGNATURES) {
    if (bytes.length >= at + signature.length && signature.every((byte, index) => bytes[at + index] === byte) && (type !== "image/webp" || (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46))) return type
  }
  return undefined
}

export const mediaType = (value: string): string => {
  if (!MEDIA_TYPE.test(value)) throw new Error(`invalid media type: ${value}`)
  return value
}
