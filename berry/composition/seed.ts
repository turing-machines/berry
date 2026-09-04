import { volatileMemory } from "../adapters/volatile-storage.ts"
import { link, type RelocatableBlock, type RelocatableGraph } from "../link.ts"
import type { Address } from "../memory/address.ts"
import { exportBundle, type Bundle } from "../memory/bundle.ts"
import { readRoutine, toolDefinitionData } from "../processor/routine.ts"
import type { OperatingSource, RoutineSource } from "./source.ts"

export type CompiledSeed = Readonly<{
  bundle: Bundle
  routines: ReadonlyMap<string, Address>
}>

const encoder = new TextEncoder()
const systemSymbol = (name: string): string => `${name}\u0000system`

const text = (routine: RoutineSource): RelocatableBlock => Object.freeze({
  data: Object.freeze([encoder.encode(routine.body)]),
  edges: Object.freeze([]),
})

const target = (routine: RoutineSource): RelocatableBlock => {
  const system = systemSymbol(routine.name)
  return Object.freeze({
    data: Object.freeze([{ symbol: system, value: "index" as const }, toolDefinitionData(routine)]),
    edges: Object.freeze([system, ...routine.tools]),
  })
}

const reachable = (source: OperatingSource, root: string): ReadonlySet<string> => {
  const found = new Set<string>()
  const visit = (name: string): void => {
    if (found.has(name)) return
    const routine = source.get(name)
    if (routine === undefined) throw new Error(`root routine does not stand in source: ${name}`)
    found.add(name)
    for (const tool of routine.tools) visit(tool)
  }
  visit(root)
  return found
}

/** Compile operating source, link its Routine graph, and export the closed Bundle. */
export const compileSeed = (source: OperatingSource, root: string): CompiledSeed => {
  for (const [symbol, routine] of source) if (symbol !== routine.name) throw new Error(`${symbol}: source key differs from routine name ${routine.name}`)
  const live = reachable(source, root)
  if (live.size !== source.size) {
    const dead = [...source.keys()].filter((name) => !live.has(name)).sort()
    throw new Error(`source contains unreachable routines: ${dead.join(", ")}`)
  }
  const blocks = new Map<string, RelocatableBlock>()
  for (const routine of source.values()) {
    blocks.set(systemSymbol(routine.name), text(routine))
    blocks.set(routine.name, target(routine))
  }
  const graph: RelocatableGraph = Object.freeze({ root, blocks })
  const memory = volatileMemory()
  const rootAddress = link(memory, graph)
  const routines = new Map<string, Address>()
  const seen = new Set<string>()
  const collect = (address: Address): void => {
    if (seen.has(address.toString())) return
    seen.add(address.toString())
    const routine = readRoutine(memory, address)
    const standing = routines.get(routine.name)
    if (standing !== undefined && !standing.equals(address)) throw new Error(`linked routines repeat name ${routine.name}`)
    routines.set(routine.name, address)
    for (const callee of routine.callees) collect(callee)
  }
  collect(rootAddress)
  return Object.freeze({ bundle: exportBundle(memory, rootAddress), routines })
}
