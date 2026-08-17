import { fault, isFault } from "../core/fault.ts"
import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import { CODEC } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, MESSAGE_TYPE } from "../core/block.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import type { ContentMessage, Message } from "../core/message.ts"
import { decodeMessage } from "../core/message.ts"
import { PROGRAM_INTERPRETERS } from "../ports/computer.ts"
import type { Program } from "../ports/computer.ts"
import { PROGRAM_FENCE_MULTIPLE, PROGRAM_FENCE_UNTERMINATED, projectMessageProgram, projectSpawnMessageProgram } from "../mmi/program.ts"
import { utf8, utf8Strict } from "../core/codec.ts"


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
    hint: "address one value; a pipe never joins parts and never coerces",
  })
}

/** §14.4: the authority refusal of a computer route on a machine that
 * grants none — minted once beside the route reader; dispatch's recheck
 * and composition's omission notice speak the same word. */
export const TOOL_ROUTE_UNGRANTED = "tool_route_ungranted"

/** §13.2: multiple, stray or unterminated fences fault, never guessed —
 * only the plain not-a-program shapes (no `#!`, a prose fence that holds
 * no program) are content and fall through to the Model route. */
const FENCE_FAULTS: ReadonlySet<string> = new Set([PROGRAM_FENCE_UNTERMINATED, PROGRAM_FENCE_MULTIPLE])


/** The sync half of the one route reader (§13.1): a MESSAGE's route is
 * decided by its projection alone — a lawful program projection takes
 * the Computer route, content takes the Model route, a broken fence
 * faults, a call/result never runs. Recovery consults this half
 * directly: it is everything the record can answer without bytes. */
export const routeOfMessage = (message: Message, at: BlockId): "model" | "computer" => {
  if (message.role === "system" || message.role === "user" || message.role === "assistant") {
    try {
      projectMessageProgram(message)
      return "computer"
    } catch (error) {
      if (isFault(error) && FENCE_FAULTS.has(error.fault.code)) throw error // §13.2: a broken fence never runs as a Model callee
      return "model"
    }
  }
  throw fault("tool_implementation_invalid", { block: at })
}

/** §13.1/§3.7: THE BYTES AND THEIR DECLARED TYPE DECIDE a blob's route —
 * `#!` is a program, a media type in the §11.8 interpreter table is a
 * program (the machine minted that identity itself; demanding a
 * redundant `#!` on top of it faulted a lawful Node server twice on a
 * live machine), any other UTF-8 text is content (a file-authored
 * prompt is a lawful standing prompt, §21), anything undecodable — ELF
 * and every binary — is the Computer's. A live blob-bodied prompt tool
 * died `program_not_executable` because the old reader routed by
 * CONTAINER. */
const routeOfBytes = (bytes: Bytes, mediaType?: string): "model" | "computer" => {
  if (bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21) return "computer" // #!
  if (mediaType !== undefined && PROGRAM_INTERPRETERS[mediaType] !== undefined) return "computer"
  try {
    utf8Strict.decode(bytes)
    return "model"
  } catch {
    return "computer"
  }
}

/**
 * The one route reader (§14.4/§13.1) — dispatch, projection and
 * recovery consult the same answer, so no two of them can ever
 * disagree. A message routes by its projection; a blob's bytes decide,
 * so the reader lives at the boundaries that hold bytes (dispatch,
 * composition) — admission pins WITHOUT routing and dispatch rechecks
 * authority (§14.4); anything else faults instead of being coerced.
 */
export const routeOf = async (source: MaterializeSource, implementation: BlockId): Promise<"model" | "computer"> => {
  const block = source.block(implementation)
  if (block === undefined) throw fault("block_unknown", { block: implementation })
  if (block.type === BLOB_TYPE) {
    return routeOfBytes(await descriptorBytes(source, block), decodeBlobRecord(block.payload).mediaType)
  }
  if (block.type === MESSAGE_TYPE) return routeOfMessage(decodeMessage(block.payload), implementation)
  throw fault("tool_implementation_invalid", { block: implementation })
}

/**
 * Program projection (§13.1): the operation selects the execution domain
 * — a blob carries its bytes with the media type its descriptor declared
 * (§11.8: the type may name the interpreter), a content message goes
 * through the §13.2 message reader and carries no type. A block neither
 * can project faults instead of being coerced or rerouted. Tool
 * implementations read STRICT; the spawn door reads the command lane
 * too (§13.2 — the gesture itself declares EXECUTE).
 */
const projectProgramWith = async (
  source: MaterializeSource,
  id: BlockId,
  readMessage: (message: ContentMessage) => string,
): Promise<Program> => {
  const block = requireBlock(source, id)
  if (block.type === BLOB_TYPE) {
    return { bytes: await descriptorBytes(source, block), mediaType: decodeBlobRecord(block.payload).mediaType }
  }
  if (block.type === MESSAGE_TYPE) {
    const message = decodeMessage(block.payload)
    if (message.role === "system" || message.role === "user" || message.role === "assistant") {
      return { bytes: utf8.encode(readMessage(message)) }
    }
  }
  throw fault("program_invalid", {
    expected: "a blob or a system/user/assistant message program",
    observed: block.type,
    hint: "tool_call, tool_result and custom blocks are not directly executable",
  })
}

export const projectProgram = async (source: MaterializeSource, id: BlockId): Promise<Program> =>
  projectProgramWith(source, id, projectMessageProgram)

export const projectSpawnProgram = async (source: MaterializeSource, id: BlockId): Promise<Program> =>
  projectProgramWith(source, id, projectSpawnMessageProgram)
