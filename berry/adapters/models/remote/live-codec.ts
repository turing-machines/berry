import { parseJson } from "../../../utils/parse-json.cjs"
import type { Context, MessagePart } from "../../../model.ts"

const LIMIT = 8 * 1024 * 1024
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
/** What a context may take of the bound: the rest is the envelope's (the voice, the operation, the options). */
const BUDGET = LIMIT - 256 * 1024

/** Tagged containers preserve arbitrary tool JSON, including marker-shaped objects. */
export function encodeLive(value: unknown): string {
  const visit = (value: unknown, depth: number): unknown => {
    if (depth > 64) throw new Error("live value is too deep")
    if (value instanceof Uint8Array) return ["bytes", Buffer.from(value).toString("base64")]
    if (Array.isArray(value)) return ["array", value.map(item => visit(item, depth + 1))]
    if (value && typeof value === "object") return ["object", Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, visit(item, depth + 1)])]
    if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) return value
    throw new Error("unsupported live value")
  }
  const text = JSON.stringify(visit(value, 0))
  if (Buffer.byteLength(text) > LIMIT) throw new Error("live value is too large")
  return text
}

/** A context the live wire carries whole: within the live road's bound, with the oldest files and pictures riding by
 * their address when the whole would not fit. A call's line took in a task's return with its files, its next open
 * passed 8 MiB, the Cloud refused it as too large, and the call ended mid-sentence (phone 2026-09-23T08:37Z). */
export const liveContext = (context: Context): Context => {
  const media = context.messages.flatMap((message, at) => message.content.flatMap((part, index) => part.kind === "data" ? [{ key: `${at}:${index}`, bytes: Math.ceil(part.data.length / 3) * 4 + 64 }] : []))
  const bare = { ...context, messages: context.messages.map(message => ({ ...message, content: message.content.map(part => part.kind === "data" ? { ...part, data: new Uint8Array() } : part) })) }
  let size = Buffer.byteLength(JSON.stringify(bare)) + media.reduce((sum, item) => sum + item.bytes, 0)
  if (size <= BUDGET) return context
  const dropped = new Set<string>()
  for (const item of media) {
    if (size <= BUDGET) break
    dropped.add(item.key)
    size -= item.bytes
  }
  return { ...context, messages: context.messages.map((message, at) => ({ ...message, content: message.content.map((part, index): MessagePart => part.kind === "data" && dropped.has(`${at}:${index}`)
    ? { kind: "text", text: `[${part.name === undefined ? "" : `${part.name}, `}${part.mediaType}, ${part.data.length} bytes at sha256:${part.address}: not carried on the call]` } : part) })) as Context["messages"] }
}

export function decodeLive(text: string): unknown {
  if (Buffer.byteLength(text) > LIMIT) throw new Error("live value is too large")
  const visit = (value: unknown, depth: number): unknown => {
    if (depth > 64) throw new Error("live value is too deep")
    if (!Array.isArray(value)) {
      if (value !== null && typeof value === "object") throw new Error("invalid live scalar")
      return value
    }
    if (value.length !== 2) throw new Error("invalid live container")
    const [kind, body] = value
    // Linear: a repeated group over a few megabytes of base64 overflowed the regular expression's stack, and the socket
    // refused a call's context with its files as an invalid message (2026-09-24, found fitting a live context).
    if (kind === "bytes" && typeof body === "string" && body.length % 4 === 0 && BASE64.test(body)) return new Uint8Array(Buffer.from(body, "base64"))
    if (kind === "array" && Array.isArray(body)) return body.map(item => visit(item, depth + 1))
    if (kind === "object" && Array.isArray(body)) {
      const result: Record<string, unknown> = Object.create(null)
      for (const pair of body) {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || Object.hasOwn(result, pair[0])) throw new Error("invalid live property")
        result[pair[0]] = visit(pair[1], depth + 1)
      }
      return result
    }
    throw new Error("invalid live container")
  }
  return visit(parseJson(text), 0)
}
