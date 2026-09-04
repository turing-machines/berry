export const declaredResponseBytes = (response: Response): number | undefined => {
  const field = response.headers.get("content-length")
  if (field === null || field === "") return undefined
  const value = Number(field)
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** Read one response under an explicit finite bound. */
export const readResponseBytes = async (response: Response, maximum: number): Promise<Uint8Array> => {
  const declared = declaredResponseBytes(response)
  if (declared !== undefined && declared > maximum) throw new Error(`HTTP response exceeds ${maximum} bytes`)
  if (response.body === null) return new Uint8Array()
  const reader = response.body.getReader()
  const pieces: Uint8Array[] = []
  let size = 0
  for (;;) {
    const next = await reader.read()
    if (next.done) break
    size += next.value.length
    if (size > maximum) {
      await reader.cancel()
      throw new Error(`HTTP response exceeds ${maximum} bytes`)
    }
    pieces.push(next.value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const piece of pieces) {
    bytes.set(piece, at)
    at += piece.length
  }
  return bytes
}
