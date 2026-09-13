/** One bounded authenticated read for every attachment consumer. */
export async function fileBytes(request: typeof fetch, uri: string, signal: AbortSignal, limit: number, partial = false): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const response = await request(uri, { signal })
  if (!response.ok) throw new Error(`Could not load the file (HTTP ${response.status}). Close the viewer and retry.`)
  const reader = response.body?.getReader()
  if (!reader) throw new Error("The file response has no readable body")
  const chunks: Uint8Array[] = []
  let size = 0, truncated = false
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      if (size + chunk.value.length > limit) {
        if (!partial) throw new Error(`This file exceeds the ${limit / 1024 / 1024} MiB preview limit. Download it to view it.`)
        chunks.push(chunk.value.subarray(0, limit - size))
        size = limit
        truncated = true
        break
      }
      chunks.push(chunk.value)
      size += chunk.value.length
    }
  } finally { await reader.cancel() }
  signal.throwIfAborted()
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length }
  return { bytes, truncated }
}
