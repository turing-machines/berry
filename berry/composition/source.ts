import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"
import { encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { ToolDefinition } from "../processor/model.ts"
import { ROUTINE_NAME_PATTERN } from "../processor/routine.ts"

const ROUTINE_NAME = new RegExp(ROUTINE_NAME_PATTERN)

export type RoutineSource = ToolDefinition & Readonly<{
  tools: readonly string[]
  body: string
}>

export type OperatingSource = ReadonlyMap<string, RoutineSource>

const mapping = (value: unknown, file: string): Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${file}: frontmatter must be a mapping`)
  return value as Readonly<Record<string, unknown>>
}

const definition = (file: string): RoutineSource => {
  const text = readFileSync(file, "utf8")
  if (!text.startsWith("---\n")) throw new Error(`${file}: routine definition requires frontmatter`)
  const end = text.indexOf("\n---\n", 4)
  if (end < 0) throw new Error(`${file}: unterminated frontmatter`)
  const fields = mapping(parse(text.slice(4, end)), file)
  const admitted = new Set(["name", "description", "parameters", "tools"])
  const unknown = Object.keys(fields).find((field) => !admitted.has(field))
  if (unknown !== undefined) throw new Error(`${file}: unknown frontmatter field ${unknown}`)
  const missing = [...admitted].find((field) => fields[field] === undefined)
  if (missing !== undefined) throw new Error(`${file}: missing frontmatter field ${missing}`)

  const name = fields["name"]
  const description = fields["description"]
  const parameters = fields["parameters"]
  const tools = fields["tools"]
  if (typeof name !== "string" || !ROUTINE_NAME.test(name)) throw new Error(`${file}: invalid routine name`)
  if (typeof description !== "string" || description.trim() === "") throw new Error(`${file}: routine description is empty`)
  if (!isJsonObject(parameters) || parameters["type"] !== "object") throw new Error(`${file}: routine parameters must be an object JSON Schema`)
  encodeJson(parameters as Json)
  if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== "string" || !ROUTINE_NAME.test(tool))) throw new Error(`${file}: tools must be routine names`)
  const names = tools as string[]
  if (new Set(names).size !== names.length) throw new Error(`${file}: tools contain a duplicate`)
  return Object.freeze({
    name,
    description,
    parameters: parameters as Readonly<Record<string, Json>>,
    tools: Object.freeze([...names]),
    body: text.slice(end + 5),
  })
}

/** Read one source definition per Markdown container; file names have no semantics. */
export const readSource = (directory: string): OperatingSource => {
  const routines = new Map<string, RoutineSource>()
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        const routine = definition(path)
        if (routines.has(routine.name)) throw new Error(`${path}: duplicate routine name ${routine.name}`)
        routines.set(routine.name, routine)
      } else throw new Error(`${path}: source containers must be directories or .md files`)
    }
  }
  visit(directory)
  if (routines.size === 0) throw new Error(`${directory}: no routine definitions`)
  for (const routine of routines.values()) {
    for (const tool of routine.tools) if (!routines.has(tool)) throw new Error(`${routine.name}: unresolved tool ${tool}`)
  }
  return new Map([...routines].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
}
