import { parse } from "yaml"
import { TOOL_NAME_PATTERN } from "../processor/context-descriptor.ts"
import { EXECUTOR_NAME_PATTERN } from "../processor/executor.ts"
import { encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { ToolDefinition } from "../processor/model.ts"

const TOOL_NAME = new RegExp(TOOL_NAME_PATTERN)
const EXECUTOR_NAME = new RegExp(EXECUTOR_NAME_PATTERN)

export type ContextDescriptorSource = ToolDefinition & Readonly<{
  executor: string
  tools: readonly string[]
  body: string
}>

export type SourceSet = ReadonlyMap<string, ContextDescriptorSource>

const mapping = (value: unknown, origin: string): Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${origin}: frontmatter must be a mapping`)
  return value as Readonly<Record<string, unknown>>
}

/** Parse one source definition. Its container name has no language meaning. */
export const parseSource = (text: string, origin: string): ContextDescriptorSource => {
  if (!text.startsWith("---\n")) throw new Error(`${origin}: context descriptor definition requires frontmatter`)
  const end = text.indexOf("\n---\n", 4)
  if (end < 0) throw new Error(`${origin}: unterminated frontmatter`)
  const fields = mapping(parse(text.slice(4, end)), origin)
  const admitted = new Set(["name", "description", "parameters", "executor", "tools"])
  const unknown = Object.keys(fields).find((field) => !admitted.has(field))
  if (unknown !== undefined) throw new Error(`${origin}: unknown frontmatter field ${unknown}`)
  const required = ["name", "description", "parameters", "tools"]
  const missing = required.find((field) => fields[field] === undefined)
  if (missing !== undefined) throw new Error(`${origin}: missing frontmatter field ${missing}`)

  const name = fields["name"]
  const description = fields["description"]
  const parameters = fields["parameters"]
  const executor = fields["executor"] ?? "model"
  const tools = fields["tools"]
  if (typeof name !== "string" || !TOOL_NAME.test(name)) throw new Error(`${origin}: invalid context descriptor name`)
  if (typeof description !== "string" || description.trim() === "") throw new Error(`${origin}: context descriptor description is empty`)
  if (!isJsonObject(parameters) || parameters["type"] !== "object") throw new Error(`${origin}: context descriptor parameters must be an object JSON Schema`)
  if (typeof executor !== "string" || !EXECUTOR_NAME.test(executor)) throw new Error(`${origin}: invalid executor name`)
  encodeJson(parameters as Json)
  if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== "string" || !TOOL_NAME.test(tool))) throw new Error(`${origin}: tools must be context descriptor names`)
  const names = tools as string[]
  if (new Set(names).size !== names.length) throw new Error(`${origin}: tools contain a duplicate`)
  return Object.freeze({
    name,
    description,
    parameters: parameters as Readonly<Record<string, Json>>,
    executor,
    tools: Object.freeze([...names]),
    body: text.slice(end + 5),
  })
}
