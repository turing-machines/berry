import { readdirSync, readFileSync } from "node:fs"
import { join, posix, relative } from "node:path"
import { parse } from "yaml"

export type SourceUnit = Readonly<{
  body: string
  description?: string
  imports: readonly string[]
}>

export type ProgramSource = Readonly<{
  description: string
  units: ReadonlyMap<string, SourceUnit>
}>

export type SeedSource = Readonly<{
  system: string
  programs: ReadonlyMap<string, ProgramSource>
}>

const ENTRY = "SKILL.md"

const record = (value: unknown, source: string): Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${source}: frontmatter must be a mapping`)
  return value as Readonly<Record<string, unknown>>
}

const readUnit = (file: string, name: string): SourceUnit => {
  const text = readFileSync(file, "utf8")
  if (!text.startsWith("---\n")) return Object.freeze({ body: text, imports: Object.freeze([]) })
  const end = text.indexOf("\n---\n", 4)
  if (end < 0) throw new Error(`${name}: unterminated frontmatter`)
  const fields = record(parse(text.slice(4, end)), name)
  const foreign = Object.keys(fields).find((field) => field !== "description" && field !== "imports")
  if (foreign !== undefined) throw new Error(`${name}: unknown frontmatter field ${foreign}`)
  const description = fields["description"]
  if (description !== undefined && (typeof description !== "string" || description.trim() === "" || description.includes("\n"))) {
    throw new Error(`${name}: description must be one nonempty line`)
  }
  const heldImports = fields["imports"] ?? []
  if (!Array.isArray(heldImports) || heldImports.some((held) => typeof held !== "string" || held === "")) {
    throw new Error(`${name}: imports must be file names`)
  }
  const imports = heldImports as string[]
  if (new Set(imports).size !== imports.length) throw new Error(`${name}: imports contain a duplicate`)
  return Object.freeze({
    body: text.slice(end + 5),
    ...(description === undefined ? {} : { description: description as string }),
    imports: Object.freeze([...imports]),
  })
}

const files = (root: string): readonly string[] => {
  const found: string[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile() && entry.name.endsWith(".md")) found.push(relative(root, path).split("\\").join("/"))
      else throw new Error(`${path}: program sources must be directories or .md files`)
    }
  }
  visit(root)
  return Object.freeze(found.sort())
}

const program = (directory: string): ProgramSource => {
  const units = new Map(files(directory).map((name) => [name, readUnit(join(directory, name), name)]))
  const entry = units.get(ENTRY)
  if (entry === undefined) throw new Error(`${directory}: program omits ${ENTRY}`)
  if (entry.description === undefined) throw new Error(`${directory}/${ENTRY}: program description is required`)
  for (const [name, unit] of units) {
    for (const imported of unit.imports) {
      const target = posix.normalize(posix.join(posix.dirname(name), imported))
      if (target.startsWith("../") || posix.isAbsolute(target) || !units.has(target)) throw new Error(`${directory}/${name}: unresolved import ${imported}`)
    }
  }
  return Object.freeze({ description: entry.description, units })
}

/** Read the operating-system source language. Names stop at this boundary. */
export const readSeedSource = (directory: string): SeedSource => {
  const programs = new Map<string, ProgramSource>()
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "system.md" && entry.isFile()) continue
    if (!entry.isDirectory()) throw new Error(`${join(directory, entry.name)}: expected a program directory`)
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name)) throw new Error(`${entry.name}: invalid program name`)
    programs.set(entry.name, program(join(directory, entry.name)))
  }
  if (programs.size === 0) throw new Error(`${directory}: no programs`)
  return Object.freeze({
    system: readFileSync(join(directory, "system.md"), "utf8"),
    programs: new Map([...programs].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)),
  })
}
