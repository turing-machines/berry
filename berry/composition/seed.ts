import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSource, selectSource } from "../compiler/compile.ts"
import { link } from "../compiler/link.ts"
import type { SourceSet } from "../compiler/source-format.ts"
import type { ToolDefinition } from "../model.ts"
import type { Tool } from "../processor/invocation.ts"
import { exportBundle, type Bundle } from "../memory/bundle.ts"

/** Compile operating source, link its ContextDescriptor graph, and export the closed Bundle; `offered` holds the
 * world's tools the composition offers, linked as definition Blocks, so a descriptor naming any other is refused at birth. */
export const compileSeed = (source: SourceSet, root: string, offered?: ReadonlyMap<string, ToolDefinition>): Bundle => {
  const memory = volatileMemory()
  const rootAddress = link(memory, compileSource(selectSource(source, root), root, offered))
  return exportBundle(memory, rootAddress)
}

/** The tools a composition offers, by name: what the seed compiler links and the ToolSet binds, the same definitions. */
export const offeredBy = (tools: readonly Pick<Tool, "definition">[]): ReadonlyMap<string, ToolDefinition> =>
  new Map(tools.map((tool) => [tool.definition.name, tool.definition] as const))

/** Where no computer stands (a bundle built ahead, an evaluation over the record alone), the names a source gives
 * to the world's tools link as bare definitions, so the seed compiles and nothing runs; a composition never uses
 * this, its own tools are its offer. Real tools given here take precedence over a placeholder of the same name. */
export const seedOffer = (source: SourceSet, tools: readonly Pick<Tool, "definition">[] = []): ReadonlyMap<string, ToolDefinition> => {
  const offered = new Map(offeredBy(tools))
  for (const descriptor of source.values()) for (const name of descriptor.tools) {
    if (source.has(name) || offered.has(name)) continue
    offered.set(name, Object.freeze({ name, description: `${name}: a tool of the world the seed names; no computer stands here, so it is linked and never runs`, parameters: { type: "object" } }))
  }
  return offered
}
