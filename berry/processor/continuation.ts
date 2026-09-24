import { decodeJson, decodeJsonText, encodeJson, isJsonObject, jsonObject, type Json } from "../utils/json.ts"
import { schemaDefinition, validateSchema } from "../utils/schema.ts"
import { Block } from "../memory/block.ts"
import { reference } from "./references.ts"

/** Calls are expressions; return and resume decide the lifetime of the current invocation. */
export type Continuation =
  | Readonly<{ if: Json; matches: Json; then: Continuation; else: Continuation }>
  | Readonly<{ return: Json }>
  | Readonly<{ resume: true }>

const keys = (value: Readonly<Record<string, unknown>>, expected: readonly string[]): void => {
  if (Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) throw new Error(`continuation: expected ${expected.join(", ")}`)
}
const bound = (depth: number): void => { if (depth > 64) throw new Error("continuation exceeds 64 levels") }

type Expression =
  | Readonly<{ kind: "register"; name: string }>
  | Readonly<{ kind: "literal"; value: Json }>
  | Readonly<{ kind: "read"; address: Expression }>
  | Readonly<{ kind: "select"; from: Expression; key: Expression }>
  | Readonly<{ kind: "method"; from: Expression; name: "data" | "bytes" }>
  | Readonly<{ kind: "decode"; from: Expression }>
  | Readonly<{ kind: "history"; end: Expression; start?: Expression }>
  | Readonly<{ kind: "projection"; name: "calls" | "inputs"; head: Expression }>

/** One address language: $ dereferences an atom before its following field selectors. */
const parseExpression = (source: string): Expression => {
  if (source.length > 8192) throw new Error("continuation expression exceeds 8192 characters")
  let at = 0
  const fail = (): never => { throw new Error(`invalid continuation expression at ${at}: ${source}`) }
  const space = (): void => { while (/\s/.test(source[at] ?? "") && at < source.length) at++ }
  const take = (token: string): boolean => { space(); if (!source.startsWith(token, at)) return false; at += token.length; return true }
  const need = (token: string): void => { if (!take(token)) fail() }
  const word = (): string => {
    space()
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(at))?.[0]
    if (name === undefined) return fail()
    at += name.length
    return name
  }
  const quoted = (): string => {
    space()
    const token = /^"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/.exec(source.slice(at))?.[0]
    if (token === undefined) return fail()
    at += token.length
    return decodeJsonText(token) as string
  }
  const atom = (depth: number): Expression => {
    bound(depth)
    if (take("$")) return { kind: "read", address: atom(depth + 1) }
    if (take("(")) { const value = expr(depth + 1); need(")"); return value }
    space()
    if (source[at] === '"') return { kind: "literal", value: quoted() }
    const number = /^(0|[1-9][0-9]*)/.exec(source.slice(at))?.[0]
    if (number !== undefined) { at += number.length; return { kind: "literal", value: Number(number) } }
    const name = word()
    if (name === "calls" || name === "inputs") {
      need("(")
      const head = expr(depth + 1)
      need(")")
      return { kind: "projection", name, head }
    }
    if (name === "json") {
      need("(")
      const from = expr(depth + 1)
      need(")")
      return { kind: "decode", from }
    }
    if (name === "history") {
      need("(")
      const first = expr(depth + 1)
      const end = take(",") ? expr(depth + 1) : undefined
      need(")")
      return end === undefined ? { kind: "history", end: first } : { kind: "history", start: first, end }
    }
    if (!["head", "base", "sessid", "frame", "context", "argument"].includes(name)) throw new Error(`unknown continuation register: ${name}; quote literal text`)
    return { kind: "register", name }
  }
  const expr = (depth: number): Expression => {
    let value = atom(depth)
    for (let count = depth; ; count++) {
      bound(count)
      if (take(".")) {
        const name = word()
        if (take("(")) {
          need(")")
          if (name !== "data" && name !== "bytes") fail()
          value = { kind: "method", from: value, name: name as "data" | "bytes" }
        } else value = { kind: "select", from: value, key: { kind: "literal", value: name } }
      } else if (take("[")) {
        const key = expr(depth + 1)
        need("]")
        value = { kind: "select", from: value, key }
      } else return value
    }
  }
  const result = expr(0)
  space()
  if (at !== source.length) fail()
  return result
}

const operator = (value: Readonly<Record<string, Json>>): string | undefined => Object.keys(value).find(key => key === "call" || key.startsWith("$"))
const expression = (value: Json, depth: number): void => {
  bound(depth)
  if (Array.isArray(value)) { value.forEach(item => expression(item, depth + 1)); return }
  if (!isJsonObject(value)) return
  const op = operator(value)
  switch (op) {
    case "$literal": keys(value, [op]); return
    case "$expr":
      keys(value, [op])
      if (typeof value[op] !== "string") throw new Error("continuation expression must be text")
      parseExpression(value[op]); return
    case "call":
      keys(value, [op, "args"])
      if (typeof value[op] !== "string" || value[op].trim() !== value[op] || value[op] === "") throw new Error("continuation call must name a callable")
      expression(value["args"]!, depth + 1); return
    case undefined: Object.values(value).forEach(item => expression(item, depth + 1)); return
    default: throw new Error(`unknown continuation operator: ${op}`)
  }
}

export const continuationDefinition = (value: unknown): Continuation => {
  const snapshot = decodeJson(encodeJson(value as Json))
  const visit = (raw: Json, depth: number): void => {
    bound(depth)
    const node = jsonObject(raw, "continuation")
    if (Object.hasOwn(node, "if")) {
      keys(node, ["if", "matches", "then", "else"])
      expression(node["if"]!, depth + 1)
      schemaDefinition(node["matches"]!, "continuation.matches")
      visit(node["then"]!, depth + 1)
      visit(node["else"]!, depth + 1)
    } else if (Object.hasOwn(node, "resume")) {
      keys(node, ["resume"])
      if (node["resume"] !== true) throw new Error("resume must be true")
    } else { keys(node, ["return"]); expression(node["return"]!, depth + 1) }
  }
  visit(snapshot, 0)
  return snapshot as unknown as Continuation
}

/** Literal data and schemas are never linker input. Paths identify expression occurrences across restoration. */
export const continuationCalls = (root?: Continuation): readonly Readonly<{ call: string; path: readonly string[] }>[] => {
  const calls: { call: string; path: readonly string[] }[] = []
  const expr = (value: Json, path: readonly string[]): void => {
    if (Array.isArray(value)) { value.forEach((item, index) => expr(item, [...path, String(index)])); return }
    if (!isJsonObject(value) || Object.hasOwn(value, "$literal") || Object.hasOwn(value, "$expr")) return
    if (Object.hasOwn(value, "call")) calls.push({ call: value["call"] as string, path: [...path, "call"] })
    Object.entries(value).forEach(([key, item]) => expr(item, [...path, key]))
  }
  const visit = (node: Continuation, path: readonly string[]): void => {
    if ("if" in node) { expr(node.if, [...path, "if"]); visit(node.then, [...path, "then"]); visit(node.else, [...path, "else"]) }
    if ("return" in node) expr(node.return, [...path, "return"])
  }
  if (root !== undefined) visit(root, [])
  return calls
}

export const continuationAt = (root: Continuation, path: readonly string[]): Continuation => {
  let node = root
  for (const key of path) {
    if (key === "then" && "then" in node) node = node.then
    else if (key === "else" && "else" in node) node = node.else
    else throw new Error("invalid continuation position")
  }
  return node
}

export type ExpressionReader = Readonly<{
  register(name: string): Json
  read(address: Json): Block
  history(head: Json, from?: Json): Json
  calls(head: Json): Json
  inputs(head: Json): Json
  call(target: string, args: Json, path: readonly string[]): Json
}>

export type ContinuationValue = Json | Block | Uint8Array

/** Crossing a JSON argument boundary preserves physical bytes and addressed edges. */
export const continuationJson = (value: ContinuationValue): Json => value instanceof Block
  ? { data: Array.from(value.data()), edges: value.edges.map(reference) }
  : value instanceof Uint8Array ? Array.from(value) : value

const select = (value: ContinuationValue, key: Json): ContinuationValue => {
  if (typeof key !== "string" && (!Number.isSafeInteger(key) || (key as number) < 0)) throw new Error("continuation field must be a name or a natural index")
  const name = String(key)
  if (value instanceof Block) {
    if (name === "edges") return value.edges.map(reference)
    if (name === "address") return reference(value.address)
    if (name === "dataSize") return value.dataSize
  } else if (value instanceof Uint8Array) {
    if (/^(0|[1-9][0-9]*)$/.test(name) && Object.hasOwn(value, name)) return value[Number(name)]!
  } else if ((isJsonObject(value) || Array.isArray(value)) && Object.hasOwn(value, name) && (!Array.isArray(value) || /^(0|[1-9][0-9]*)$/.test(name))) return (value as Record<string, Json>)[name]!
  throw new Error(`continuation field is unavailable: ${name}`)
}

const evaluate = (node: Expression, reader: ExpressionReader): ContinuationValue => {
  const child = (value: Expression): ContinuationValue => evaluate(value, reader)
  switch (node.kind) {
    case "literal": return node.value
    case "register": return reader.register(node.name)
    case "read": return reader.read(continuationJson(child(node.address)))
    case "select": return select(child(node.from), continuationJson(child(node.key)))
    case "method": {
      const block = child(node.from)
      if (!(block instanceof Block)) throw new Error(`${node.name}() requires a Block`)
      return block[node.name]()
    }
    case "decode": {
      const value = child(node.from)
      if (typeof value === "string") return decodeJsonText(value)
      if (!(value instanceof Uint8Array)) throw new Error("json() requires bytes or JSON text")
      return decodeJson(value)
    }
    case "history": return reader.history(continuationJson(child(node.end)), node.start === undefined ? undefined : continuationJson(child(node.start)))
    case "projection": return reader[node.name](continuationJson(child(node.head)))
  }
}

export const continuationValue = (value: Json, reader: ExpressionReader, path: readonly string[] = []): ContinuationValue => {
  const child = (item: Json, key: string): Json => continuationJson(continuationValue(item, reader, [...path, key]))
  if (Array.isArray(value)) return value.map((item, index) => child(item, String(index)))
  if (!isJsonObject(value)) return value
  switch (operator(value)) {
    case "$literal": return value["$literal"]!
    case "$expr": return evaluate(parseExpression(value["$expr"] as string), reader)
    case "call": return reader.call(value["call"] as string, child(value["args"]!, "args"), path)
    case undefined: return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, child(item, key)]))
    default: throw new Error("unknown continuation operator")
  }
}

export const continuationMatches = (value: Json, schema: Json): boolean => {
  try { validateSchema(value, schema, "continuation condition"); return true } catch { return false }
}

/** How many times a declared continuation sends a model back to work over stops it did not accept, between two
 * inputs that wake it; the stop after the last is admitted by its accepting branch, with the conditions it still
 * missed named on the return. A resume is a retry loop and every retry loop ends (Stan staging trace 2026-09-23:
 * `else: {resume: true}` refused one research task 63 times, 14.46 M input tokens, until the provider refused its
 * window, and held a finished page 12 times until the chat cancelled it; the person received neither). */
export const CONTINUATION_RESUMES = 2

/** The condition name a stop is admitted with when the check its condition calls could not run: a check whose refusal
 * is a bounded resume is advisory, and a check that cannot answer is its bound spent, never a refusal and never a
 * failure of the work it was to judge (phone 2026-09-20: a finished site's check got 502 twelve times on its 113 KB of
 * facts, the task went back to work, a second check failed the same way, and the site never reached the person). */
export const UNCHECKED = "unchecked"

/** The names a tested value misses its condition by: an object's fields read against the schema's own field (or its
 * additionalProperties), a required field that is absent by its name, and a value that is no object, or a condition
 * that names no fields, as `condition`. Empty when the value matches. */
export const unmetConditions = (value: Json, schema: Json): readonly string[] => {
  if (continuationMatches(value, schema)) return []
  if (!isJsonObject(value) || !isJsonObject(schema)) return ["condition"]
  const properties = isJsonObject(schema["properties"]) ? schema["properties"] : {}
  const others = schema["additionalProperties"]
  const unmet = (Array.isArray(schema["required"]) ? schema["required"] : []).filter((name): name is string => typeof name === "string" && !Object.hasOwn(value, name))
  for (const [name, field] of Object.entries(value)) {
    const rule = Object.hasOwn(properties, name) ? properties[name]! : others
    if (rule !== undefined && !continuationMatches(field, rule)) unmet.push(name)
  }
  return unmet.length === 0 ? ["condition"] : unmet
}
