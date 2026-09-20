import { encodeBase64 } from "./base64.ts"
import { parseJson } from "./parse-json.cjs"
const MEDIA_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/

export const extension = (mediaType: string): string => {
  const known: Readonly<Record<string, string>> = {
    "text/plain": "txt", "text/markdown": "md", "text/html": "html", "text/csv": "csv", "application/json": "json", "application/octet-stream": "bin",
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

/** Binary formats which have a native model content representation. Capability
 * selection belongs to the model adapter, independently of window accounting. */
export const isModelMedia = (type: string): boolean => /^(image|video|audio)\//.test(type) || type === "application/pdf"

/** The bytes of a PDF begin with its signature, whatever a file was called. */
export const isPdf = (bytes: Uint8Array): boolean => bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d

/** Only inert, recognizable media receives an inline HTTP content type. */
export const playbackType = (bytes: Uint8Array): string | undefined => {
  const image = imageType(bytes)
  if (image) return image
  const at = (offset: number, value: string): boolean => [...value].every((char, index) => bytes[offset + index] === char.charCodeAt(0))
  if (at(0, "RIFF") && at(8, "WAVE")) return "audio/wav"
  if (at(0, "fLaC")) return "audio/flac"
  if (at(0, "ID3") || (bytes[0] === 0xff && bytes[1] !== undefined && (bytes[1] & 0xe6) === 0xe2)) return "audio/mpeg"
  if (at(0, "OggS")) return "application/ogg"
  if (at(4, "ftyp") && bytes.length >= 12) return at(8, "M4A ") || at(8, "M4B ") ? "audio/mp4" : "video/mp4"
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const header = new TextDecoder().decode(bytes.subarray(0, 128))
    if (header.includes("webm")) return "video/webm"
  }
  return undefined
}

export const binaryMediaType = (bytes: Uint8Array): string | undefined =>
  playbackType(bytes) ?? ([37, 80, 68, 70, 45].every((byte, index) => bytes[index] === byte) ? "application/pdf" : undefined)

export const mediaType = (value: string): string => {
  if (!MEDIA_TYPE.test(value)) throw new Error(`invalid media type: ${value}`)
  return value
}

/** Display/upload hints never change the file bytes or grant execution authority. */
export const fileMediaType = (bytes: Uint8Array, path?: string, supplied?: string): string => {
  const binary = binaryMediaType(bytes)
  if (binary && binary !== "application/ogg") return binary
  const hint = supplied?.split(";")[0]?.trim().toLowerCase()
  if (hint && hint !== "application/octet-stream" && MEDIA_TYPE.test(hint)) return hint
  const types: Readonly<Record<string, string>> = { json: "application/json", csv: "text/csv", txt: "text/plain", md: "text/markdown", py: "text/plain", js: "text/javascript", ts: "text/plain", html: "text/html", pdf: "application/pdf", mp3: "audio/mpeg", mp4: "video/mp4", wav: "audio/wav", m4a: "audio/mp4", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/ogg", webm: "video/webm", mov: "video/quicktime" }
  const named = types[path?.split(".").at(-1)?.toLowerCase() ?? ""] ?? binary
  if (named) return named
  if (bytes.length === 0) return "application/octet-stream"
  // A display hint can recognize text without granting HTTP execution authority.
  const sample = bytes.subarray(0, 4096)
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(sample, { stream: sample.length < bytes.length })
    if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(text)) return "application/octet-stream"
    if (bytes.length <= 256 * 1024) {
      try { parseJson(new TextDecoder().decode(bytes), { repair: false }); return "application/json" } catch { /* Plain text has no JSON envelope. */ }
    }
    return "text/plain"
  } catch { return "application/octet-stream" }
}
