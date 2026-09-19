import { parseJson } from "../../../utils/parse-json.cjs"
import { throwIfAborted } from "./abort.ts"

/** A preview's failure written for the person who opened the file. Every other error is a fault of ours: the viewer
 * says it to the log and shows a sentence, never an exception's name (2026-09-20, Pixel 9: the document read
 * "TypeError: undefined is not a function", and the log held nothing). */
export class PreviewError extends Error {}

/** Stored strings are values, not JSON quoting for the reader to interpret. */
export function fileText(bytes: Uint8Array, mediaType: string, truncated: boolean): Readonly<{ text: string; prose: boolean }> {
  const text = new TextDecoder().decode(bytes, { stream: truncated })
  if (mediaType === "application/json" && !truncated) {
    try {
      const value = parseJson(text, { repair: false })
      return typeof value === "string" ? { text: value, prose: true } : { text: JSON.stringify(value, null, 2), prose: false }
    } catch { /* Invalid or partial JSON remains exact visible text, never repaired content. */ }
  }
  return { text, prose: mediaType === "text/markdown" }
}

/** One bounded authenticated read for every attachment consumer. */
export async function fileBytes(request: typeof fetch, uri: string, signal: AbortSignal, limit: number, partial = false): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const response = await request(uri, { signal })
  if (!response.ok) throw new PreviewError(`Could not load the file (HTTP ${response.status}). Close the viewer and retry.`)
  const reader = response.body?.getReader()
  if (!reader) throw new Error("The file response has no readable body")
  const chunks: Uint8Array[] = []
  let size = 0, truncated = false
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      if (size + chunk.value.length > limit) {
        if (!partial) throw new PreviewError(`This file exceeds the ${limit / 1024 / 1024} MiB preview limit. Download it to view it.`)
        chunks.push(chunk.value.subarray(0, limit - size))
        size = limit
        truncated = true
        break
      }
      chunks.push(chunk.value)
      size += chunk.value.length
    }
  } finally { await reader.cancel() }
  throwIfAborted(signal)
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length }
  return { bytes, truncated }
}
