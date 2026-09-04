import { Address, ADDRESS_PATTERN } from "../memory/address.ts"
import { edgeSet, type Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { compileSource } from "../compiler/compile.ts"
import { link } from "../compiler/link.ts"
import { parseSource, type ContextDescriptorSource } from "../compiler/source-format.ts"
import { exactArguments, visibleAddress, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { Context, ToolDefinition } from "../processor/model.ts"
import { decodeText } from "../processor/text.ts"

type BuildLimits = Readonly<{ sources: number; bytes: number }>
type BuildArgument = Readonly<{ root: Address; sources: readonly Address[] }>

const decodeBuildArgument = (block: Block, maximum: number): BuildArgument => {
  const data = decodeJson(block.data())
  if (!isJsonObject(data) || Object.keys(data).length !== 1 || !Number.isSafeInteger(data["root"])) throw new Error("build argument must contain one root edge index")
  if (block.edges.length === 0 || block.edges.length > maximum) throw new Error(`build argument must hold from 1 through ${maximum} source edges`)
  const root = block.edges[data["root"] as number]
  if (root === undefined) throw new Error("build root edge index is outside its source set")
  return Object.freeze({ root, sources: Object.freeze(block.edges.filter((edge) => !edge.equals(root))) })
}

const encodeBuildArgument = (memory: Memory, context: Context, args: Readonly<Record<string, Json>>, maximum: number): Address => {
  exactArguments(args, ["root", "sources"])
  const root = visibleAddress(context, args["root"], "build.root")
  const held = args["sources"]
  if (!Array.isArray(held)) throw new Error("build.sources must be an array of addresses")
  const sources = held.map((value) => visibleAddress(context, value, "build source"))
  const spellings = [root, ...sources].map(String)
  if (new Set(spellings).size !== spellings.length) throw new Error("build source addresses must be unique and exclude root")
  if (spellings.length > maximum) throw new Error(`build accepts at most ${maximum} source Blocks`)
  const edges = edgeSet([root, ...sources])
  return memory.append(encodeJson({ root: edges.findIndex((edge) => edge.equals(root)) }), edges)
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
      description: `Developer operation used only when the operator asks to create or rebuild a language program; never use it to run an existing ContextDescriptor. Compile and link one closed set of visible UTF-8 source Blocks containing at most ${limits.bytes} total bytes into the current graph Memory. root is the source Block for the entry ContextDescriptor; sources are every other source Block. Each Block contains one Markdown definition with frontmatter fields name, description, parameters, tools, and optional executor followed by its entry text body. The returned Address is immediately callable through call.`,
      parameters: {
        type: "object",
        required: ["root", "sources"],
        additionalProperties: false,
        properties: {
          root: { type: "string", pattern: ADDRESS_PATTERN },
          sources: { type: "array", maxItems: limits.sources - 1, items: { type: "string", pattern: ADDRESS_PATTERN } },
        },
      },
    })
  }

  encode(memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address {
    return encodeBuildArgument(memory, context, args, this.#limits.sources)
  }

  project(argument: Block): Readonly<Record<string, Json>> {
    const decoded = decodeBuildArgument(argument, this.#limits.sources)
    return Object.freeze({ root: decoded.root.toString(), sources: decoded.sources.map(String) })
  }

  async execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const argument = memory.get(invocation.argument)
    if (argument === undefined) throw new Error("build argument does not stand")
    const decoded = decodeBuildArgument(argument, this.#limits.sources)
    const descriptors = new Map<string, ContextDescriptorSource>()
    let size = 0
    const accept = (address: Address): ContextDescriptorSource => {
      const source = memory.get(address)
      if (source === undefined) throw new Error(`build source does not stand: ${address}`)
      if (source.edges.length !== 0) throw new Error(`build source must be a leaf Block: ${address}`)
      size += source.data().length
      if (size > this.#limits.bytes) throw new Error(`build sources exceed ${this.#limits.bytes} bytes`)
      const descriptor = parseSource(decodeText(source), address.toString())
      if (descriptors.has(descriptor.name)) throw new Error(`build contains duplicate context descriptor name: ${descriptor.name}`)
      descriptors.set(descriptor.name, descriptor)
      return descriptor
    }
    const root = accept(decoded.root).name
    for (const address of decoded.sources) accept(address)
    return link(memory, compileSource(descriptors, root))
  }
}
