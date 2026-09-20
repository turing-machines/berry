import { continuationCalls } from "../processor/continuation.ts"
import type { Json } from "../utils/json.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSource, selectSource, sourceEntry } from "../compiler/compile.ts"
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

/** A deployment's contract on the root: the root's source with a returns schema, so the machine refuses a return that is
 * not the JSON the deployment asks for and the model returns again, instead of a narration standing as the answer
 * (WebArena 2026-09-16: "Let me extract all 308 orders now" returned as the answer of a run that had the page open). The
 * seed's own text is untouched; the contract is the deployment's, like its bounds and its argument. */
export const withReturns = (source: SourceSet, root: string, returns: Json): SourceSet => {
  const entry = sourceEntry(source, root)
  if (entry === undefined) throw new Error(`no source descriptor named ${root}`)
  return new Map([...source, [entry[0], Object.freeze({ ...entry[1], returns })]])
}

/** The tools a composition offers, by name: what the seed compiler links and the ToolSet binds, the same definitions. */
export const offeredBy = (tools: readonly Pick<Tool, "definition">[]): ReadonlyMap<string, ToolDefinition> =>
  new Map(tools.map((tool) => [tool.definition.name, tool.definition] as const))

/** Where no computer stands (a bundle built ahead, an evaluation over the record alone), the names a source gives
 * to the world's tools link as bare definitions, so the seed compiles and nothing runs; a composition never uses
 * this, its own tools are its offer. Real tools given here take precedence over a placeholder of the same name. */
export const seedOffer = (source: SourceSet, tools: readonly Pick<Tool, "definition">[] = []): ReadonlyMap<string, ToolDefinition> => {
  const offered = new Map(offeredBy(tools))
  for (const descriptor of source.values()) for (const name of [...descriptor.tools, ...continuationCalls(descriptor.on_stop).map(node => node.call)]) {
    if (sourceEntry(source, name, descriptor) !== undefined || offered.has(name)) continue
    offered.set(name, Object.freeze({ name, description: `${name}: a tool of the world the seed names; no computer stands here, so it is linked and never runs`, parameters: { type: "object" } }))
  }
  return offered
}
