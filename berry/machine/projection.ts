import { fault, isFault } from "../core/fault.ts"
import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import { CODEC } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, MESSAGE_TYPE } from "../core/block.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import { decodeMessage } from "../core/message.ts"
import { projectMessageProgram } from "../mmi/program.ts"

const utf8 = new TextEncoder()

/** The one reading seam for both projections: committed blocks and their
 * blob bytes, supplied by the caller's snapshot. */
export type MaterializeSource = Readonly<{
  block: (id: BlockId) => Block | undefined
  blobBytes: (blob: BlobId) => Promise<Bytes | undefined>
}>

/** §5.9: a committed descriptor never dangles — absent bytes are a
 * storage fault, not content. */
const descriptorBytes = async (source: MaterializeSource, descriptor: Block): Promise<Bytes> => {
  const record = decodeBlobRecord(descriptor.payload)
  const bytes = await source.blobBytes(record.blob)
  if (bytes === undefined) throw fault("blob_bytes_missing", { blob: record.blob })
  return bytes
}

const requireBlock = (source: MaterializeSource, id: BlockId): Block => {
  const block = source.block(id)
  if (block === undefined) throw fault("block_unknown", { block: id })
  return block
}

/**
 * Pipe materialization (§11.15) — narrow by law: a blob becomes its raw
 * bytes; a message with exactly one text or JSON part becomes UTF-8 or
 * canonical JSON; a single `block` part becomes bytes only when it
 * targets a blob. Everything else faults — never joined, never coerced.
 */
export const materializePipe = async (source: MaterializeSource, id: BlockId): Promise<Bytes> => {
  const block = requireBlock(source, id)
  if (block.type === BLOB_TYPE) return descriptorBytes(source, block)
  if (block.type === MESSAGE_TYPE) {
    const message = decodeMessage(block.payload)
    if ((message.role === "system" || message.role === "user" || message.role === "assistant") && message.parts.length === 1) {
      const part = message.parts[0]
      if (part !== undefined) {
        if (part.kind === "text") return utf8.encode(part.text)
        if (part.kind === "json") return CODEC.bytes(part.value)
        const target = requireBlock(source, part.block)
        if (target.type === BLOB_TYPE) return descriptorBytes(source, target)
      }
    }
  }
  throw fault("pipe_not_materializable", {
    expected: "a blob, a message with exactly one text or JSON part, or one block part targeting a blob",
    observed: block.type,
    mend: "address one value; a pipe never joins parts and never coerces",
  })
}

/** §13.2: multiple, stray or unterminated fences fault, never guessed —
 * only the plain not-a-program shapes (no `#!`, a prose fence that holds
 * no program) are content and fall through to the Model route. */
const FENCE_FAULTS: ReadonlySet<string> = new Set(["program_fence_unterminated", "program_fence_multiple"])

/**
 * The one route reader (§14.4/§13.1) — admission, dispatch and recovery
 * consult the same answer, so no two of them can ever disagree. A blob or
 * a lawful program projection takes the Computer route; content takes the
 * Model route; anything else faults instead of being coerced.
 */
export const routeOf = (read: (id: BlockId) => Block | undefined, implementation: BlockId): "model" | "computer" => {
  const block = read(implementation)
  if (block === undefined) throw fault("block_unknown", { block: implementation })
  if (block.type === BLOB_TYPE) return "computer"
  if (block.type === MESSAGE_TYPE) {
    const message = decodeMessage(block.payload)
    if (message.role === "system" || message.role === "user" || message.role === "assistant") {
      try {
        projectMessageProgram(message)
        return "computer"
      } catch (error) {
        if (isFault(error) && FENCE_FAULTS.has(error.fault.code)) throw error // §13.2: a broken fence never runs as a Model callee
        return "model"
      }
    }
  }
  throw fault("tool_implementation_invalid", { block: implementation })
}

/**
 * Program projection (§13.1): the operation selects the execution domain,
 * and under `sys_spawn` the pinned block projects into program bytes — a
 * blob as a Computer loader format, a content message through the one
 * §13.2 program reader. A block neither can project faults instead of
 * being coerced or rerouted.
 */
export const projectProgramBytes = async (source: MaterializeSource, id: BlockId): Promise<Bytes> => {
  const block = requireBlock(source, id)
  if (block.type === BLOB_TYPE) return descriptorBytes(source, block)
  if (block.type === MESSAGE_TYPE) {
    const message = decodeMessage(block.payload)
    if (message.role === "system" || message.role === "user" || message.role === "assistant") {
      return utf8.encode(projectMessageProgram(message))
    }
  }
  throw fault("program_invalid", {
    expected: "a blob or a system/user/assistant message program",
    observed: block.type,
    mend: "tool_call, tool_result and custom blocks are not directly executable",
  })
}
