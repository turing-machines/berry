/** Values at this boundary are decoded JSON, never provider text or runtime objects. */
export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

export const object = (value: Json): value is Readonly<Record<string, Json>> => value !== null && typeof value === "object" && !Array.isArray(value)

/** Detach before calling outside code. Reject values JSON serialization would silently lose. */
export const snapshot = (value: unknown): Json => {
  const ancestors = new Set<object>()
  const visit = (value: unknown, depth: number): Json => {
    if (depth > 128) throw new Error("llmjson: JSON nesting exceeds 128")
    if (value === null || typeof value === "string" || typeof value === "boolean") return value
    if (typeof value === "number" && Number.isFinite(value)) return Object.is(value, -0) ? 0 : value
    if (typeof value !== "object" || value === null) throw new Error("llmjson: expected a JSON value")
    if (ancestors.has(value)) throw new Error("llmjson: cyclic JSON value")
    if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error("llmjson: expected a plain JSON object")
    ancestors.add(value)
    const descriptors = Object.getOwnPropertyDescriptors(value)
    for (const key of Reflect.ownKeys(descriptors)) {
      if (Array.isArray(value) && key === "length") continue
      const descriptor = descriptors[key as string]!
      if (typeof key !== "string" || !descriptor.enumerable || !("value" in descriptor)) throw new Error("llmjson: JSON properties must be enumerable data")
    }
    let result: Json
    if (Array.isArray(value)) {
      if (Object.keys(value).length !== value.length) throw new Error("llmjson: expected a dense JSON array")
      result = Object.freeze(Array.from({ length: value.length }, (_, index) => {
        const descriptor = descriptors[String(index)]
        if (descriptor === undefined) throw new Error("llmjson: expected a dense JSON array")
        return visit(descriptor.value, depth + 1)
      }))
    } else result = Object.freeze(Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, visit(descriptor.value, depth + 1)])))
    ancestors.delete(value)
    return result
  }
  return visit(value, 0)
}

export const equal = (left: Json, right: Json): boolean => {
  if (left === right) return true
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length && left.every((item, index) => equal(item, right[index]!))
  if (!object(left) || !object(right)) return false
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equal(left[key]!, right[key]!))
}
