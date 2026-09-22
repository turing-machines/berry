import type { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { compileSource } from "../compiler/compile.ts"
import { link } from "../compiler/link.ts"
import { parseSourceBlock, type ContextDescriptorSource } from "../compiler/source-format.ts"
import { argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import type { Json } from "../utils/json.ts"
import type { ToolDefinition } from "../model.ts"
import { decodeUtf8 } from "../utils/utf8.ts"

/** The bounds of a build, and the world's tools a source definition may name as the composition offers them; absent, a
 * definition names only others in its source library. */
type BuildLimits = Readonly<{ sources: number; bytes: number; offered?: () => ReadonlyMap<string, ToolDefinition> }>

const buildSources = (memory: Memory, argument: Address, args: Readonly<Record<string, Json>>, maximum: number): readonly Address[] => {
  exactArguments(args, ["sources"])
  const held = args["sources"]
  if (!Array.isArray(held)) throw new Error("build.sources must be an array of references")
  const sources = held.map((value) => argumentEdge(memory, argument, value, "build source"))
  if (sources.length === 0 || sources.length > maximum) throw new Error(`build accepts from 1 through ${maximum} source Blocks`)
  if (edgeSet(sources).length !== sources.length) throw new Error("build source addresses must be unique")
  return sources
}

/** Deterministically compile and link source Blocks into the standing Memory. */
export class Build implements Tool {
  readonly definition: ToolDefinition
  readonly #limits: BuildLimits

  constructor(limits: BuildLimits) {
    if (!Number.isSafeInteger(limits.sources) || limits.sources <= 0) throw new Error("build source limit must be a positive integer")
    if (!Number.isSafeInteger(limits.bytes) || limits.bytes <= 0) throw new Error("build byte limit must be a positive integer")
    this.#limits = Object.freeze({ ...limits })
    this.definition = Object.freeze({
      name: "build",
      description: `Developer operation used only when the operator asks to create or rebuild Berry context definitions; never use it to run an existing ContextDescriptor. Compile and link one closed set of visible UTF-8 source Blocks containing at most ${limits.bytes} total bytes into the current graph Memory. Each Block contains one or more top-level Markdown definitions beginning with model and its explicit class, then name and description, optional parameters and tools, followed by system text. Exactly one definition is named main; it becomes the returned root ContextDescriptor Address, immediately callable through call.`,
      parameters: {
        type: "object",
        required: ["sources"],
        additionalProperties: false,
        properties: {
          sources: { type: "array", minItems: 1, maxItems: limits.sources, items: { type: "string", pattern: REFERENCE_PATTERN } },
        },
      },
    })
  }

  async execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const sources = buildSources(memory, invocation.argument, argumentObject(memory, invocation.argument, this.definition), this.#limits.sources)
    const descriptors = new Map<string, ContextDescriptorSource>()
    let size = 0
    for (const address of sources) {
      const source = memory.get(address)
      if (source === undefined) throw new Error(`build source does not stand: ${address}`)
      if (source.edges.length !== 0) throw new Error(`build source must be a leaf Block: ${address}`)
      size += source.data().length
      if (size > this.#limits.bytes) throw new Error(`build sources exceed ${this.#limits.bytes} bytes`)
      for (const descriptor of parseSourceBlock(decodeUtf8(source.data()), reference(address))) {
        if (descriptors.has(descriptor.name)) throw new Error(`build contains duplicate context descriptor name: ${descriptor.name}`)
        descriptors.set(descriptor.name, descriptor)
      }
    }
    return link(memory, compileSource(descriptors, "main", this.#limits.offered?.()))
  }
}
