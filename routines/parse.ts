import { isJsonObject, type Json } from "../machine/history/canonical.ts"
import { parseYaml } from "../machine/assembly/yaml.ts"
import { Routine, type Hooks, type ModelNeed } from "./routine.ts"

const FIELDS = new Set(["name", "description", "input_schema", "output_schema", "model", "tools", "hooks"])
const MODEL_FIELDS = new Set(["class", "needs", "effort", "select"])

const unknown = (value: { readonly [key: string]: Json }, allowed: ReadonlySet<string>, where: string): void => {
  const field = Object.keys(value).find(key => !allowed.has(key))
  if (field !== undefined) throw new Error(`${where} has unknown field ${field}`)
}

const model = (value: Json | undefined, where: string): ModelNeed | undefined => {
  if (value === undefined) return undefined
  if (!isJsonObject(value)) throw new Error(`${where}: model is not a mapping`)
  unknown(value, MODEL_FIELDS, `${where}: model`)
  for (const field of ["class", "effort"]) if (field in value && typeof value[field] !== "string") throw new Error(`${where}: model ${field} is not text`)
  for (const field of ["needs", "select"]) if (field in value && !isJsonObject(value[field])) throw new Error(`${where}: model ${field} is not a mapping`)
  return {
    class: (value["class"] as string | undefined) ?? "generator",
    ...(value["needs"] === undefined ? {} : { needs: value["needs"] }),
    ...(value["effort"] === undefined ? {} : { effort: value["effort"] as string }),
    ...(value["select"] === undefined ? {} : { select: value["select"] }),
  }
}

/** Hooks as a mapping from an event to the names of the tools that hook it. */
const hooks = (value: Json | undefined, where: string): Hooks | undefined => {
  if (value === undefined) return undefined
  if (!isJsonObject(value)) throw new Error(`${where}: hooks is not a mapping`)
  for (const [event, listed] of Object.entries(value)) {
    if (!Array.isArray(listed) || listed.some(name => typeof name !== "string")) throw new Error(`${where}: hooks ${event} is not a list of names`)
  }
  return value as Hooks
}

/** Reads a routine from its text: a frontmatter between `---` lines, then the instruction. Every field is
 * checked strictly: an unknown or invalid one is refused, and defaults come only from omission. Read from a
 * file, the file's name must be the routine's name. */
export const parseRoutine = (source: string, file?: string): Routine => {
  const where = file ?? "a routine"
  const text = source.replace(/\r\n/g, "\n")
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(text)
  if (match === null) throw new Error(`${where} does not begin with a frontmatter between --- lines`)
  const frontmatter = parseYaml(match[1]!)
  if (!isJsonObject(frontmatter)) throw new Error(`${where}: the frontmatter is not a mapping`)
  unknown(frontmatter, FIELDS, where)
  const { name, description, tools } = frontmatter
  const inputSchema = frontmatter["input_schema"]
  const outputSchema = frontmatter["output_schema"]
  if (typeof name !== "string") throw new Error(`${where}: name is not text`)
  if (file !== undefined && file.split("/").at(-1) !== `${name}.md`) throw new Error(`${where} holds routine ${name}, so its file must be ${name}.md`)
  if (typeof description !== "string") throw new Error(`${where}: description is not text`)
  if (tools !== undefined && (!Array.isArray(tools) || tools.some(tool => typeof tool !== "string"))) throw new Error(`${where}: tools is not a list of names`)
  const need = model(frontmatter["model"], where)
  const hooked = hooks(frontmatter["hooks"], where)
  return new Routine({
    name,
    description,
    ...(inputSchema === undefined ? {} : { inputSchema }),
    ...(outputSchema === undefined ? {} : { outputSchema }),
    text: match[2]!.trim(),
    ...(need === undefined ? {} : { model: need }),
    ...(tools === undefined ? {} : { tools: tools as string[] }),
    ...(hooked === undefined ? {} : { hooks: hooked }),
  })
}
