import { ADDRESS_PATTERN, type Address } from "../memory/address.ts"
import { edgeSet, type Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { compileSource } from "../compiler/compile.ts"
import { link } from "../compiler/link.ts"
import { parseSourceBlock, type ContextDescriptorSource } from "../compiler/source-format.ts"
import { exactArguments, visibleAddress, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import type { Json } from "../processor/json.ts"
import type { Context, ToolDefinition } from "../processor/model.ts"
import { decodeText } from "../processor/text.ts"

type BuildLimits = Readonly<{ sources: number; bytes: number }>

const decodeBuildArgument = (block: Block, maximum: number): readonly Address[] => {
  if (block.data().length !== 0) throw new Error("build argument data must be empty")
  if (block.edges.length === 0 || block.edges.length > maximum) throw new Error(`build argument must hold from 1 through ${maximum} source edges`)
  return block.edges
}

const encodeBuildArgument = (memory: Memory, context: Context, args: Readonly<Record<string, Json>>, maximum: number): Address => {
  exactArguments(args, ["sources"])
  const held = args["sources"]
  if (!Array.isArray(held)) throw new Error("build.sources must be an array of addresses")
  const sources = held.map((value) => visibleAddress(context, value, "build source"))
  if (sources.length === 0 || sources.length > maximum) throw new Error(`build accepts from 1 through ${maximum} source Blocks`)
  if (edgeSet(sources).length !== sources.length) throw new Error("build source addresses must be unique")
  return memory.append(new Uint8Array(), sources)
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
      description: `Developer operation used only when the operator asks to create or rebuild a language program; never use it to run an existing ContextDescriptor. Compile and link one closed set of visible UTF-8 source Blocks containing at most ${limits.bytes} total bytes into the current graph Memory. Each Block contains one or more top-level Markdown definitions with frontmatter fields name, description, parameters, and tools followed by system text. Exactly one definition is named main; it becomes the returned root ContextDescriptor Address, immediately callable through call.`,
      parameters: {
        type: "object",
        required: ["sources"],
        additionalProperties: false,
        properties: {
          sources: { type: "array", minItems: 1, maxItems: limits.sources, items: { type: "string", pattern: ADDRESS_PATTERN } },
        },
      },
    })
  }

  encode(memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address {
    return encodeBuildArgument(memory, context, args, this.#limits.sources)
  }

  project(argument: Block): Readonly<Record<string, Json>> {
    return Object.freeze({ sources: decodeBuildArgument(argument, this.#limits.sources).map(String) })
  }

  async execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const argument = memory.get(invocation.argument)
    if (argument === undefined) throw new Error("build argument does not stand")
    const sources = decodeBuildArgument(argument, this.#limits.sources)
    const descriptors = new Map<string, ContextDescriptorSource>()
    let size = 0
    for (const address of sources) {
      const source = memory.get(address)
      if (source === undefined) throw new Error(`build source does not stand: ${address}`)
      if (source.edges.length !== 0) throw new Error(`build source must be a leaf Block: ${address}`)
      size += source.data().length
      if (size > this.#limits.bytes) throw new Error(`build sources exceed ${this.#limits.bytes} bytes`)
      for (const descriptor of parseSourceBlock(decodeText(source), address.toString())) {
        if (descriptors.has(descriptor.name)) throw new Error(`build contains duplicate context descriptor name: ${descriptor.name}`)
        descriptors.set(descriptor.name, descriptor)
      }
    }
    return link(memory, compileSource(descriptors, "main"))
  }
}
