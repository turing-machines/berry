import { volatileMemory } from "../adapters/volatile-storage.ts"
import { link, type RelocatableBlock, type RelocatableGraph } from "../link.ts"
import { exportBundle, type Bundle } from "../memory/bundle.ts"
import { toolDefinitionData } from "../processor/context-descriptor.ts"
import { executorData } from "../processor/executor.ts"
import type { ContextDescriptorSource, OperatingSource } from "./source.ts"

const encoder = new TextEncoder()
const entrySymbol = (name: string): string => `${name}\u0000entry`
const executorSymbol = (name: string): string => `\u0000executor\u0000${name}`

const text = (descriptor: ContextDescriptorSource): RelocatableBlock => Object.freeze({
  data: Object.freeze([encoder.encode(descriptor.body)]),
  edges: Object.freeze([]),
})

const target = (descriptor: ContextDescriptorSource): RelocatableBlock => {
  const entry = entrySymbol(descriptor.name)
  const executor = executorSymbol(descriptor.executor ?? "model")
  return Object.freeze({
    data: Object.freeze([{ symbol: executor, value: "index" as const }, { symbol: entry, value: "index" as const }, toolDefinitionData(descriptor)]),
    edges: Object.freeze([executor, entry, ...descriptor.tools]),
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
export const compileSeed = (source: OperatingSource, root: string): Bundle => {
  for (const [symbol, descriptor] of source) if (symbol !== descriptor.name) throw new Error(`${symbol}: source key differs from context descriptor name ${descriptor.name}`)
  const live = reachable(source, root)
  if (live.size !== source.size) {
    const dead = [...source.keys()].filter((name) => !live.has(name)).sort()
    throw new Error(`source contains unreachable context descriptors: ${dead.join(", ")}`)
  }
  const blocks = new Map<string, RelocatableBlock>()
  for (const descriptor of source.values()) {
    const executor = descriptor.executor ?? "model"
    blocks.set(executorSymbol(executor), Object.freeze({ data: Object.freeze([executorData(executor)]), edges: Object.freeze([]) }))
    blocks.set(entrySymbol(descriptor.name), text(descriptor))
    blocks.set(descriptor.name, target(descriptor))
  }
  const graph: RelocatableGraph = Object.freeze({ root, blocks })
  const memory = volatileMemory()
  const rootAddress = link(memory, graph)
  return exportBundle(memory, rootAddress)
}
