import { encodeUtf8 } from "../utils/utf8.ts"
import type { RelocatableBlock, RelocatableGraph } from "./link.ts"
import { toolDefinitionData } from "../processor/context-descriptor.ts"
import type { ContextDescriptorSource, SourceSet } from "./source-format.ts"

const systemSymbol = (name: string): string => `${name}\u0000system`

const target = (descriptor: ContextDescriptorSource): RelocatableBlock => {
  const system = systemSymbol(descriptor.name)
  return Object.freeze({
    data: Object.freeze([{ symbol: system, value: "index" as const }, toolDefinitionData(descriptor)]),
    edges: Object.freeze([system, ...descriptor.tools]),
  })
}

const reachable = (source: SourceSet, root: string): ReadonlySet<string> => {
  const found = new Set<string>()
  const visit = (name: string): void => {
    if (found.has(name)) return
    const descriptor = source.get(name)
    if (descriptor === undefined) throw new Error(`source dependency is unresolved: ${name}`)
    found.add(name)
    for (const tool of descriptor.tools) visit(tool)
  }
  visit(root)
  return found
}

/** Erase one closed source program into a relocatable graph. */
export const compileSource = (source: SourceSet, root: string): RelocatableGraph => {
  for (const [symbol, descriptor] of source) if (symbol !== descriptor.name) throw new Error(`${symbol}: source key differs from context descriptor name ${descriptor.name}`)
  if (!source.has(root)) throw new Error(`source root is missing: ${root}`)
  const live = reachable(source, root)
  if (live.size !== source.size) {
    const dead = [...source.keys()].filter((name) => !live.has(name)).sort()
    throw new Error(`source contains unreachable context descriptors: ${dead.join(", ")}`)
  }
  const blocks = new Map<string, RelocatableBlock>()
  for (const descriptor of source.values()) {
    blocks.set(systemSymbol(descriptor.name), Object.freeze({ data: Object.freeze([encodeUtf8(descriptor.body)]), edges: Object.freeze([]) }))
    blocks.set(descriptor.name, target(descriptor))
  }
  return Object.freeze({ root, blocks })
}
