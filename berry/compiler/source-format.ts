import { encodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { isAlias, isMap, isScalar, isSeq, parseDocument, type Document } from "yaml"
import { TOOL_NAME_PATTERN, contextPolicy, type ContextPolicy } from "../processor/context-descriptor.ts"
import { schemaDefinition } from "../utils/schema.ts"
import type { ToolDefinition } from "../model.ts"

const TOOL_NAME = new RegExp(TOOL_NAME_PATTERN)

/** The direct interface names initial frame tools and exports presented by a
 * descriptor read, routines of this source and offered world tools alike. */
export type ContextDescriptorSource = ToolDefinition & ContextPolicy & Readonly<{
  tools: readonly string[]
  body: string
  sourcePath?: string
}>

/** Keys identify source definitions; callable names need only be unique within their source container. */
export type SourceSet = ReadonlyMap<string, ContextDescriptorSource>

export type SourceFence = Readonly<{ marker: string; length: number }>

/** Definition boundaries and transclusions share the same literal-code boundary. */
export const sourceFence = (line: string, fence: SourceFence | undefined): SourceFence | undefined => {
  if (fence !== undefined) {
    const closing = line.trim()
    return closing.length >= fence.length && [...closing].every(character => character === fence.marker) ? undefined : fence
  }
  const opening = /^(`{3,}|~{3,})/.exec(line)?.[1]
  return opening === undefined ? undefined : { marker: opening[0] as string, length: opening.length }
}

const mapping = (value: unknown, origin: string): Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${origin}: frontmatter must be a mapping`)
  return value as Readonly<Record<string, unknown>>
}

const starts = (text: string): readonly number[] => {
  const found = [0]
  let fence: SourceFence | undefined
  for (let at = 0; at < text.length;) {
    const end = text.indexOf("\n", at)
    const next = end < 0 ? text.length : end + 1
    const line = text.slice(at, end < 0 ? text.length : end)
    const before = fence
    fence = sourceFence(line, fence)
    if (before === undefined && fence === undefined && at > 0 && line === "---" && text.startsWith("model:", next)) found.push(at)
    at = next
  }
  return Object.freeze(found)
}

/** YAML quotes distinguish literal strings from expressions; the linked graph retains that distinction. */
const sourceContinuation = (document: Document, root: unknown, value: Json): Json => {
  const resolve = (node: unknown): unknown => isAlias(node) ? node.resolve(document) : node
  const lower = (raw: unknown, value: Json, control: boolean, depth = 0): Json => {
    if (depth > 64) throw new Error("continuation exceeds 64 levels")
    const node = resolve(raw)
    if (isScalar(node)) return typeof value === "string" && node.type === "PLAIN" ? { $expr: value } : value
    if (isSeq(node) && Array.isArray(value)) return value.map((item, index) => lower(node.items[index], item, false, depth + 1))
    if (!isMap(node) || !isJsonObject(value)) return value
    if (Object.hasOwn(value, "$expr")) throw new Error("$expr is a compiled expression, not source syntax")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
      key === "$literal" || key === "call" || control && key === "matches" ? item
        : lower(node.get(key, true), item, control && (key === "then" || key === "else"), depth + 1),
    ]))
  }
  return lower(root, value, true)
}

const definition = (text: string, origin: string): ContextDescriptorSource => {
  // A definition says the class of model it runs on before anything else, its name included: which of the three
  // classes a routine belongs to is read from its first lines and never from an absence.
  if (!text.startsWith("---\nmodel:")) throw new Error(`${origin}: definition must begin with frontmatter whose first field is model`)
  const end = text.indexOf("\n---\n", 4)
  if (end < 0) throw new Error(`${origin}: unterminated frontmatter`)
  const document = parseDocument(text.slice(4, end))
  if (document.errors.length > 0) throw document.errors[0]
  const fields = { ...mapping(document.toJS(), origin) }
  if (fields["on_stop"] !== undefined) fields["on_stop"] = sourceContinuation(document, document.get("on_stop", true), fields["on_stop"] as Json)
  const required = ["model", "name", "description"]
  const allowed = [...required, "on_stop", "parameters", "tools", "effects", "wait", "returns", "session", "questions"]
  const unknown = Object.keys(fields).find((field) => !allowed.includes(field))
  if (unknown !== undefined) throw new Error(`${origin}: unknown frontmatter field ${unknown}`)
  const missing = required.find((field) => fields[field] === undefined)
  if (missing !== undefined) throw new Error(`${origin}: missing frontmatter field ${missing}`)
  // `model: generation` is the class alone, the short way to write `model: {class: generation}`: a routine that asks
  // nothing else of its model says one word, and one that names a role or a parameter writes the mapping. Only a
  // string is a class (YAML reads `true`, `null` and `12` as other things). This is source syntax: the descriptor
  // that stands holds the mapping, whichever way it was written.
  if (typeof fields["model"] === "string") fields["model"] = { class: fields["model"] }
  const model = fields["model"]
  if (typeof model !== "object" || model === null || Array.isArray(model) || (model as Record<string, unknown>)["class"] === undefined) throw new Error(`${origin}: model is a class (generation, live or classifier) or a mapping that names its class`)

  const name = fields["name"]
  const description = fields["description"]
  const parameters = fields["parameters"] === undefined ? { type: "object", additionalProperties: false } : fields["parameters"]
  const tools = fields["tools"] === undefined ? [] : fields["tools"]
  if (typeof name !== "string" || !TOOL_NAME.test(name)) throw new Error(`${origin}: invalid context descriptor name`)
  if (typeof description !== "string" || description.trim() === "") throw new Error(`${origin}: context descriptor description is empty`)
  if (!isJsonObject(parameters) || parameters["type"] !== "object") throw new Error(`${origin}: context descriptor parameters must be an object JSON Schema`)
  encodeJson(parameters as Json)
  schemaDefinition(parameters as Json, `${name}.parameters`)
  if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== "string" || tool.trim() !== tool || tool === "")) throw new Error(`${origin}: tools must be definition names, relative source paths or names of the world's tools`)
  const names = tools as string[]
  if (new Set(names).size !== names.length) throw new Error(`${origin}: tools contain a duplicate`)
  if (fields["questions"] !== undefined && names.length > 0) throw new Error(`${origin}: a routine that classifies calls no tools: the classifier class and tools exclude each other`)
  const body = text.slice(end + 5)
  return Object.freeze({
    name,
    ...contextPolicy(fields),
    description,
    parameters: parameters as Readonly<Record<string, Json>>,
    tools: Object.freeze([...names]),
    body: body.endsWith("\n") ? body.slice(0, -1) : body,
  })
}

/** Parse every top-level Markdown definition in one source Block. */
export const parseSourceBlock = (text: string, origin: string): readonly ContextDescriptorSource[] => {
  text = text.replace(/\r\n/g, "\n")
  const offsets = starts(text)
  return Object.freeze(offsets.map((start, index) => definition(text.slice(start, offsets[index + 1]), `${origin}:${index + 1}`)))
}
