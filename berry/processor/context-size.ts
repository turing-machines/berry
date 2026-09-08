import type { Context } from "../model.ts"

/** Portable projection bytes, not provider tokens or encoded request bytes.
 * Binary content and opaque continuation count in full. */
export const contextBytes = (context: Pick<Context, "system" | "tools" | "messages">): number => {
  let bytes = Buffer.byteLength(context.system) + Buffer.byteLength(JSON.stringify(context.tools))
  for (const message of context.messages) {
    const content = message.content.map(part => {
      if (part.kind === "text") return part
      bytes += part.data.length
      return { kind: part.kind, address: part.address, mediaType: part.mediaType }
    })
    const continuation = message.role === "assistant" ? message.continuation : undefined
    if (continuation !== undefined) bytes += continuation.data.length
    bytes += Buffer.byteLength(JSON.stringify({ ...message, content, ...(continuation === undefined ? {} : { continuation: { address: continuation.address, mediaType: continuation.mediaType } }) }))
  }
  return bytes
}
