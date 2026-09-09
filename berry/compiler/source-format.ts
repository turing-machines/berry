import { encodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { parse } from "yaml"
import { TOOL_NAME_PATTERN } from "../processor/context-descriptor.ts"
import type { ToolDefinition } from "../model.ts"

const TOOL_NAME = new RegExp(TOOL_NAME_PATTERN)

export type ContextDescriptorSource = ToolDefinition & Readonly<{
  tools: readonly string[]
  /** the surface is declared: `surface: record` keeps the computer's tools off this descriptor's frames. */
  surface?: "record"
  body: string
}>

export type SourceSet = ReadonlyMap<string, ContextDescriptorSource>

const mapping = (value: unknown, origin: string): Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${origin}: frontmatter must be a mapping`)
  return value as Readonly<Record<string, unknown>>
}

const starts = (text: string): readonly number[] => {
  const found = [0]
  let fence: Readonly<{ marker: string; length: number }> | undefined
  for (let at = 0; at < text.length;) {
    const end = text.indexOf("\n", at)
    const next = end < 0 ? text.length : end + 1
    const line = text.slice(at, end < 0 ? text.length : end)
    if (fence === undefined) {
      const opening = /^(`{3,}|~{3,})/.exec(line)?.[1]
      if (opening !== undefined) fence = { marker: opening[0] as string, length: opening.length }
      else if (at > 0 && line === "---" && text.startsWith("name:", next)) found.push(at)
    } else {
      const active = fence
      const closing = line.trim()
      if (closing.length >= active.length && [...closing].every((character) => character === active.marker)) fence = undefined
    }
    at = next
  }
  return Object.freeze(found)
}

const definition = (text: string, origin: string): ContextDescriptorSource => {
  if (!text.startsWith("---\nname:")) throw new Error(`${origin}: definition must begin with frontmatter whose first field is name`)
  const end = text.indexOf("\n---\n", 4)
  if (end < 0) throw new Error(`${origin}: unterminated frontmatter`)
  const fields = mapping(parse(text.slice(4, end)), origin)
  const required = ["name", "description", "parameters", "tools"]
  const unknown = Object.keys(fields).find((field) => !required.includes(field) && field !== "surface")
  if (unknown !== undefined) throw new Error(`${origin}: unknown frontmatter field ${unknown}`)
  const missing = required.find((field) => fields[field] === undefined)
  if (missing !== undefined) throw new Error(`${origin}: missing frontmatter field ${missing}`)

  const name = fields["name"]
  const description = fields["description"]
  const parameters = fields["parameters"]
  const tools = fields["tools"]
  if (typeof name !== "string" || !TOOL_NAME.test(name)) throw new Error(`${origin}: invalid context descriptor name`)
  if (typeof description !== "string" || description.trim() === "") throw new Error(`${origin}: context descriptor description is empty`)
  if (!isJsonObject(parameters) || parameters["type"] !== "object") throw new Error(`${origin}: context descriptor parameters must be an object JSON Schema`)
  encodeJson(parameters as Json)
  if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== "string" || !TOOL_NAME.test(tool))) throw new Error(`${origin}: tools must be context descriptor names`)
  const names = tools as string[]
  if (new Set(names).size !== names.length) throw new Error(`${origin}: tools contain a duplicate`)
  const surface = fields["surface"]
  if (surface !== undefined && surface !== "record") throw new Error(`${origin}: surface must be record when given`)
  const body = text.slice(end + 5)
  return Object.freeze({
    name,
    description,
    parameters: parameters as Readonly<Record<string, Json>>,
    tools: Object.freeze([...names]),
    ...(surface === undefined ? {} : { surface: "record" as const }),
    body: body.endsWith("\n") ? body.slice(0, -1) : body,
  })
}

/** Parse every top-level Markdown definition in one source Block. */
export const parseSourceBlock = (text: string, origin: string): readonly ContextDescriptorSource[] => {
  const offsets = starts(text)
  return Object.freeze(offsets.map((start, index) => definition(text.slice(start, offsets[index + 1]), `${origin}:${index + 1}`)))
}
