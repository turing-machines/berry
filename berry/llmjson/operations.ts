import { object, snapshot, type Json } from "./value.ts"

export type Path = readonly (string | number)[]
export type Operation =
  | Readonly<{ op: "set"; path: Path; value: Json }>
  | Readonly<{ op: "remove"; path: Path }>
  | Readonly<{ op: "splice"; path: Path; index: number; deleteCount: number; items: readonly Json[] }>

const path = { type: "array", items: { anyOf: [{ type: "string" }, { type: "integer", minimum: 0 }] } }
const operation = (op: string, properties: Readonly<Record<string, Json>>, description: string): Json => ({
  type: "object", additionalProperties: false, description,
  required: ["op", "path", ...Object.keys(properties)],
  properties: { op: { const: op }, path, ...properties },
})

export const responseSchema: Json = snapshot({
  type: "object", additionalProperties: false, required: ["operations", "reason"],
  properties: {
    operations: {
      type: "array",
      items: { oneOf: [
        operation("set", { value: {} }, "Replace the root, set an object key, or replace an existing array element. Parent containers must exist."),
        operation("remove", {}, "Remove an existing object key. The root and array elements cannot be removed; use splice for arrays."),
        operation("splice", { index: { type: "integer", minimum: 0 }, deleteCount: { type: "integer", minimum: 0 }, items: { type: "array", items: {} } }, "Replace a contiguous array range. Index and deleteCount must fit the current array; index equal to length appends."),
      ] },
    },
    reason: { type: "string", minLength: 1, description: "Explain the proposed changes, or why this observation warrants no change." },
  },
})

// Paths address own JSON members. Numeric array positions and string object keys
// are deliberately distinct; no pointer escaping, prototype traversal or implicit parents.
const member = (container: Json, key: string | number): Json => {
  if (Array.isArray(container)) {
    if (typeof key !== "number" || !Number.isSafeInteger(key) || key < 0 || key >= container.length) throw new Error("llmjson: array path requires an existing integer position")
    return container[key]!
  }
  if (!object(container) || typeof key !== "string" || !Object.hasOwn(container, key)) throw new Error("llmjson: path requires an existing object key")
  return container[key]!
}

const put = (container: Json, key: string | number, value: Json): Json => {
  if (Array.isArray(container)) {
    member(container, key)
    return container.map((held, index) => index === key ? value : held)
  }
  if (!object(container) || typeof key !== "string") throw new Error("llmjson: set requires an object key or an existing array position")
  return { ...container, [key]: value }
}

const at = (state: Json, path: Path, change: (value: Json) => Json): Json => {
  if (path.length === 0) return change(state)
  const [key, ...rest] = path
  return put(state, key!, at(member(state, key!), rest, change))
}

/** Called only with an envelope admitted against responseSchema. No input is mutated. */
export const applyOperations = (state: Json, operations: readonly Operation[]): Json => {
  let next = state
  for (const operation of operations) {
    const { path } = operation
    if (operation.op === "set") {
      next = path.length === 0 ? operation.value : at(next, path.slice(0, -1), container => put(container, path.at(-1)!, operation.value))
    } else if (operation.op === "remove") {
      if (path.length === 0) throw new Error("llmjson: cannot remove the root")
      next = at(next, path.slice(0, -1), container => {
        const key = path.at(-1)!
        if (!object(container) || typeof key !== "string") throw new Error("llmjson: remove requires an object key; use splice for arrays")
        member(container, key)
        return Object.fromEntries(Object.entries(container).filter(([name]) => name !== key))
      })
    } else {
      next = at(next, path, container => {
        const { index, deleteCount, items } = operation
        if (!Array.isArray(container)) throw new Error("llmjson: splice requires an array")
        if (!Number.isSafeInteger(index) || !Number.isSafeInteger(deleteCount) || index < 0 || deleteCount < 0 || index > container.length || deleteCount > container.length - index) throw new Error("llmjson: splice range exceeds the array")
        return [...container.slice(0, index), ...items, ...container.slice(index + deleteCount)]
      })
    }
  }
  return next
}
