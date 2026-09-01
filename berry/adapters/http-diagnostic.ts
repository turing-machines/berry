const MAX_FAULT_BYTES = 2_048
const MAX_DIAGNOSTIC_LENGTH = 300

const jsonMediaType = (value: string | null): boolean => {
  if (value === null) return false
  const mediaType = value.split(";", 1)[0]?.trim().toLowerCase() ?? ""
  return mediaType === "application/json" || mediaType.endsWith("+json")
}

const boundedBody = async (response: Response): Promise<Uint8Array | undefined> => {
  if (response.body === null) return undefined
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const read = await reader.read()
      if (read.done) break
      size += read.value.length
      if (size > MAX_FAULT_BYTES) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      chunks.push(read.value)
    }
  } catch {
    await reader.cancel().catch(() => undefined)
    return undefined
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.length
  }
  return body
}

/** Select one bounded public diagnostic from fields owned by this adapter.
 * Arbitrary HTTP fault bodies are outside data and never become diagnostics. */
export const httpDiagnostic = async (response: Response, fields: readonly string[]): Promise<string | undefined> => {
  if (!jsonMediaType(response.headers.get("content-type"))) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const bytes = await boundedBody(response)
  if (bytes === undefined) return undefined
  let decoded: unknown
  try {
    decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  } catch {
    return undefined
  }
  if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) return undefined
  const record = decoded as Readonly<Record<string, unknown>>
  for (const field of fields) {
    const value = record[field]
    if (typeof value !== "string") continue
    const message = value.trim().replace(/\s+/g, " ")
    if (message !== "" && message.length <= MAX_DIAGNOSTIC_LENGTH) return message
  }
  return undefined
}
