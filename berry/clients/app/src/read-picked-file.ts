/** A selected blob is streamed under a byte limit even if its metadata was wrong. */
export async function readPickedFile(uri: string, maximum: number): Promise<ArrayBuffer> {
  const response = await fetch(uri, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error("This file could not be opened. Choose it again.") }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maximum) throw new Error("This file is too large. Choose a file under 8 MB.")
      chunks.push(value)
    }
    const bytes = new Uint8Array(size)
    let at = 0
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length }
    return bytes.buffer
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}
