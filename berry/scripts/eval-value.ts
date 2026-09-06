import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"

/** Task oracles interpret final speech; the runtime never parses it as JSON. */
export const speechValue = (value: Json): Json => {
  for (let depth = 0; depth < 8; depth += 1) {
    if (Array.isArray(value) && value.length > 0 && value.every(part => isJsonObject(part) && Object.keys(part).length === 1 && typeof part.text === "string")) {
      value = value.map(part => (part as { text: string }).text).join("\n")
    }
    if (Array.isArray(value)) {
      const objects = value.filter(isJsonObject)
      if (objects.length === 1 && value.every(item => typeof item === "string" || item === objects[0])) value = objects[0]!
    }
    if (typeof value !== "string") break
    const text = value
    try {
      // Explanations and fenced JSON may precede the final answer paragraph.
      // This is an oracle reading convention, never a runtime value coercion.
      const last = value.trim().split(/\n\s*\n/).at(-1)!
      if (last !== value.trim()) {
        const answer = parseJson(last) as Json
        if (typeof answer !== "string" || last.startsWith('"') || /^sha256:[0-9a-f]{64}$/.test(answer)) {
          value = answer
          continue
        }
      }
      const parsed = parseJson(value) as Json
      if (parsed === value) break
      value = parsed
    } catch {
      // A final object may be surrounded by prose without paragraph breaks.
      // Bound candidate work and require an object, not repaired prose text.
      const starts = [...text.matchAll(/\{(?=\s*")/g)].slice(-64)
      let object: Json | undefined
      for (const match of starts) {
        try {
          const candidate = parseJson(text.slice(match.index, text.lastIndexOf("}") + 1)) as Json
          if (isJsonObject(candidate)) { object = candidate; break }
        } catch { /* This opening belongs to prose or an earlier example. */ }
      }
      if (object === undefined) break
      value = object
    }
  }
  return value
}

/** Follow only an actually carried reference, never an unbound printed hash. */
export const evalValue = (memory: Memory, address: Address): Json => {
  let block = memory.get(address)!
  for (let depth = 0; depth < 8; depth += 1) {
    const value = speechValue(decodeJson(block.data()))
    const edge = typeof value === "string" ? block.edges.find(edge => `sha256:${edge}` === value) : undefined
    if (edge === undefined) return value
    block = memory.get(edge)!
  }
  throw new Error("evaluation value exceeds eight handoffs")
}
