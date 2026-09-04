import { posix } from "node:path"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { link, type SourcePart } from "../link.ts"
import type { Address } from "../memory/address.ts"
import { exportBundle, type Bundle } from "../memory/bundle.ts"
import { PROGRAM_ENTRY, type ProgramSource, type SeedSource, type SourceUnit } from "./source.ts"

export type Seed = Readonly<{
  bundle: Bundle
  programs: ReadonlyMap<string, Address>
}>

const symbol = (program: string, file: string): string => `${program}/${file}`

const target = (program: ProgramSource, importer: string, imported: string): string => {
  const name = posix.normalize(posix.join(posix.dirname(importer), imported))
  if (!program.units.has(name)) throw new Error(`${importer}: unresolved import ${imported}`)
  return name
}

const parts = (programName: string, program: ProgramSource, name: string, unit: SourceUnit): readonly SourcePart[] => {
  if (unit.imports.length === 0) return [unit.body]
  return [unit.body, "\n\nImports:\n", ...unit.imports.flatMap((imported): SourcePart[] => {
    const file = target(program, name, imported)
    const description = program.units.get(file)?.description
    return [file, "=", { symbol: symbol(programName, file) }, ...(description === undefined ? ["\n"] : [` — ${description}\n`])]
  })]
}

/** Compile the operating source language, link it, and export its closed Bundle. */
export const seed = (source: SeedSource): Seed => {
  const memory = volatileMemory()
  const units = new Map<string, readonly SourcePart[]>()
  for (const [programName, program] of source.programs) {
    for (const [name, unit] of program.units) units.set(symbol(programName, name), parts(programName, program, name, unit))
  }
  units.set("system", [source.system, "\n\nPrograms:\n", ...[...source.programs].flatMap(([name, program]): SourcePart[] => [
    name,
    "=",
    { symbol: symbol(name, PROGRAM_ENTRY) },
    ` — ${program.description}\n`,
  ])])
  const programs = new Map([...source.programs.keys()].map((name) => [name, link(memory, { units, root: symbol(name, PROGRAM_ENTRY) })]))
  const root = link(memory, { units, root: "system" })
  return Object.freeze({ bundle: exportBundle(memory, root), programs })
}
