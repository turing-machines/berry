import { volatileMemory } from "../adapters/volatile-storage.ts"
import { link, type RelocatableBlock, type RelocatableGraph } from "../link.ts"
import type { Address } from "../memory/address.ts"
import { exportBundle, type Bundle } from "../memory/bundle.ts"
import { readContextDescriptor, toolDefinitionData } from "../processor/context-descriptor.ts"
import type { ContextDescriptorSource, OperatingSource } from "./source.ts"

export type CompiledSeed = Readonly<{
  bundle: Bundle
  descriptors: ReadonlyMap<string, Address>
}>

const encoder = new TextEncoder()
const systemSymbol = (name: string): string => `${name}\u0000system`

const text = (descriptor: ContextDescriptorSource): RelocatableBlock => Object.freeze({
  data: Object.freeze([encoder.encode(descriptor.body)]),
  edges: Object.freeze([]),
})

const target = (descriptor: ContextDescriptorSource): RelocatableBlock => {
  const system = systemSymbol(descriptor.name)
  return Object.freeze({
    data: Object.freeze([{ symbol: system, value: "index" as const }, toolDefinitionData(descriptor)]),
    edges: Object.freeze([system, ...descriptor.tools]),
  })
}

const reachable = (source: OperatingSource, root: string): ReadonlySet<string> => {
  const found = new Set<string>()
  const visit = (name: string): void => {
    if (found.has(name)) return
    const descriptor = source.get(name)
    if (descriptor === undefined) throw new Error(`root context descriptor does not stand in source: ${name}`)
    found.add(name)
    for (const tool of descriptor.tools) visit(tool)
  }
  visit(root)
  return found
}

/** Compile operating source, link its ContextDescriptor graph, and export the closed Bundle. */
export const compileSeed = (source: OperatingSource, root: string): CompiledSeed => {
  for (const [symbol, descriptor] of source) if (symbol !== descriptor.name) throw new Error(`${symbol}: source key differs from context descriptor name ${descriptor.name}`)
  const live = reachable(source, root)
  if (live.size !== source.size) {
    const dead = [...source.keys()].filter((name) => !live.has(name)).sort()
    throw new Error(`source contains unreachable context descriptors: ${dead.join(", ")}`)
  }
  const blocks = new Map<string, RelocatableBlock>()
  for (const descriptor of source.values()) {
    blocks.set(systemSymbol(descriptor.name), text(descriptor))
    blocks.set(descriptor.name, target(descriptor))
  }
  const graph: RelocatableGraph = Object.freeze({ root, blocks })
  const memory = volatileMemory()
  const rootAddress = link(memory, graph)
  const descriptors = new Map<string, Address>()
  const seen = new Set<string>()
  const collect = (address: Address): void => {
    if (seen.has(address.toString())) return
    seen.add(address.toString())
    const descriptor = readContextDescriptor(memory, address)
    const standing = descriptors.get(descriptor.name)
    if (standing !== undefined && !standing.equals(address)) throw new Error(`linked context descriptors repeat name ${descriptor.name}`)
    descriptors.set(descriptor.name, address)
    for (const tool of descriptor.tools) collect(tool)
  }
  collect(rootAddress)
  return Object.freeze({ bundle: exportBundle(memory, rootAddress), descriptors })
}
