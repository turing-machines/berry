import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"
import { encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { ToolDefinition } from "../processor/model.ts"
import { TOOL_NAME_PATTERN } from "../processor/context-descriptor.ts"
import { EXECUTOR_NAME_PATTERN } from "../processor/executor.ts"

const TOOL_NAME = new RegExp(TOOL_NAME_PATTERN)
const EXECUTOR_NAME = new RegExp(EXECUTOR_NAME_PATTERN)

export type ContextDescriptorSource = ToolDefinition & Readonly<{
  executor?: string
  tools: readonly string[]
  body: string
}>

export type OperatingSource = ReadonlyMap<string, ContextDescriptorSource>

const mapping = (value: unknown, file: string): Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${file}: frontmatter must be a mapping`)
  return value as Readonly<Record<string, unknown>>
}

const definition = (file: string): ContextDescriptorSource => {
  const text = readFileSync(file, "utf8")
  if (!text.startsWith("---\n")) throw new Error(`${file}: context descriptor definition requires frontmatter`)
  const end = text.indexOf("\n---\n", 4)
  if (end < 0) throw new Error(`${file}: unterminated frontmatter`)
  const fields = mapping(parse(text.slice(4, end)), file)
  const admitted = new Set(["name", "description", "parameters", "executor", "tools"])
  const unknown = Object.keys(fields).find((field) => !admitted.has(field))
  if (unknown !== undefined) throw new Error(`${file}: unknown frontmatter field ${unknown}`)
  const required = ["name", "description", "parameters", "tools"]
  const missing = required.find((field) => fields[field] === undefined)
  if (missing !== undefined) throw new Error(`${file}: missing frontmatter field ${missing}`)

  const name = fields["name"]
  const description = fields["description"]
  const parameters = fields["parameters"]
  const executor = fields["executor"] ?? "model"
  const tools = fields["tools"]
  if (typeof name !== "string" || !TOOL_NAME.test(name)) throw new Error(`${file}: invalid context descriptor name`)
  if (typeof description !== "string" || description.trim() === "") throw new Error(`${file}: context descriptor description is empty`)
  if (!isJsonObject(parameters) || parameters["type"] !== "object") throw new Error(`${file}: context descriptor parameters must be an object JSON Schema`)
  if (typeof executor !== "string" || !EXECUTOR_NAME.test(executor)) throw new Error(`${file}: invalid executor name`)
  encodeJson(parameters as Json)
  if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== "string" || !TOOL_NAME.test(tool))) throw new Error(`${file}: tools must be context descriptor names`)
  const names = tools as string[]
  if (new Set(names).size !== names.length) throw new Error(`${file}: tools contain a duplicate`)
  return Object.freeze({
    name,
    description,
    parameters: parameters as Readonly<Record<string, Json>>,
    ...(executor === "model" ? {} : { executor }),
    tools: Object.freeze([...names]),
    body: text.slice(end + 5),
  })
}

/** Read one source definition per Markdown container; file names have no semantics. */
export const readSource = (directory: string): OperatingSource => {
  const descriptors = new Map<string, ContextDescriptorSource>()
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        const descriptor = definition(path)
        if (descriptors.has(descriptor.name)) throw new Error(`${path}: duplicate context descriptor name ${descriptor.name}`)
        descriptors.set(descriptor.name, descriptor)
      } else throw new Error(`${path}: source containers must be directories or .md files`)
    }
  }
  visit(directory)
  if (descriptors.size === 0) throw new Error(`${directory}: no context descriptor definitions`)
  for (const descriptor of descriptors.values()) {
    for (const tool of descriptor.tools) if (!descriptors.has(tool)) throw new Error(`${descriptor.name}: unresolved tool ${tool}`)
  }
  return new Map([...descriptors].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
}
