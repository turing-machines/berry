import type { RelocatableBlock, RelocatableGraph } from "./link.ts"
import { toolDefinitionData } from "../processor/context-descriptor.ts"
import { executorData } from "../processor/executor.ts"
import type { ContextDescriptorSource, SourceSet } from "./source-format.ts"

const encoder = new TextEncoder()
const entrySymbol = (name: string): string => `${name}\u0000entry`
const executorSymbol = (name: string): string => `\u0000executor\u0000${name}`

const target = (descriptor: ContextDescriptorSource): RelocatableBlock => {
  const entry = entrySymbol(descriptor.name)
  const executor = executorSymbol(descriptor.executor)
  return Object.freeze({
    data: Object.freeze([{ symbol: executor, value: "index" as const }, { symbol: entry, value: "index" as const }, toolDefinitionData(descriptor)]),
    edges: Object.freeze([executor, entry, ...descriptor.tools]),
  })
}

const reachable = (source: SourceSet, root: string): ReadonlySet<string> => {
  const found = new Set<string>()
  const visit = (name: string): void => {
    if (found.has(name)) return
    const descriptor = source.get(name)
    if (descriptor === undefined) throw new Error(`context descriptor does not stand in source: ${name}`)
    found.add(name)
    for (const tool of descriptor.tools) visit(tool)
  }
  visit(root)
  return found
}

/** Erase one closed source program into a relocatable graph. */
export const compileSource = (source: SourceSet, root: string): RelocatableGraph => {
  for (const [symbol, descriptor] of source) if (symbol !== descriptor.name) throw new Error(`${symbol}: source key differs from context descriptor name ${descriptor.name}`)
  const live = reachable(source, root)
  if (live.size !== source.size) {
    const dead = [...source.keys()].filter((name) => !live.has(name)).sort()
    throw new Error(`source contains unreachable context descriptors: ${dead.join(", ")}`)
  }
  const blocks = new Map<string, RelocatableBlock>()
  for (const descriptor of source.values()) {
    blocks.set(executorSymbol(descriptor.executor), Object.freeze({ data: Object.freeze([executorData(descriptor.executor)]), edges: Object.freeze([]) }))
    blocks.set(entrySymbol(descriptor.name), Object.freeze({ data: Object.freeze([encoder.encode(descriptor.body)]), edges: Object.freeze([]) }))
    blocks.set(descriptor.name, target(descriptor))
  }
  return Object.freeze({ root, blocks })
}
