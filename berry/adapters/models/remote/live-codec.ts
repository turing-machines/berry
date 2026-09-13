import { parseJson } from "../../../utils/parse-json.cjs"

const LIMIT = 8 * 1024 * 1024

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
    if (kind === "bytes" && typeof body === "string" && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body)) return new Uint8Array(Buffer.from(body, "base64"))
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
