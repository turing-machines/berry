import { fault } from "../../core/fault.ts"
import type { Bytes } from "../../core/codec.ts"
import type { StreamFraming } from "../../ports/process-bridge.ts"
import { BLOB_TYPE, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import { decodeBlobPayload, isMediaType } from "../../core/blob.ts"
import { decodeMessage } from "../../core/message.ts"
import { projectMessageProgram } from "../../aci/program.ts"
import { SYS_EXEC, decodeProcessPayload, processIdFromText, readExecInput } from "../../core/process.ts"
import type { ExecuteContext, SystoolDef } from "./shared.ts"
import { SettleError, materializePipeBytes, requireObjectInput, resolveAt } from "./shared.ts"
import type { StepView } from "../step-view.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

/**
 * sys_exec (§8, §10): start an addressed program in Computer. The chosen
 * systool selects the execution domain: the same blob may be a program here
 * and a standing prompt under sys_run. A shebang or blob is a Computer
 * loader format, not another Berry execution engine.
 */
const decodeArgs = (raw: unknown): readonly string[] => {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.some((a) => typeof a !== "string")) {
    throw fault("sys_exec_input_invalid", { field: "args", expected: "string[]" })
  }
  return raw as string[]
}

const decodeFraming = (raw: unknown): StreamFraming => {
  if (raw === undefined) return "lines"
  if (raw === "lines" || raw === "whole") return raw
  throw fault("sys_exec_input_invalid", {
    field: "stream",
    expected: '"lines" (newline records) or "whole" (entire stdout as one blob)',
    observed: String(raw),
  })
}

/** The declared media type of the launch's byte artifacts (§7): the launch
 * boundary names the bytes, the sink never sniffs them. */
const decodeArtifactType = (raw: unknown): string | undefined => {
  if (raw === undefined) return undefined
  if (typeof raw === "string" && isMediaType(raw)) return raw
  throw fault("sys_exec_input_invalid", {
    field: "mediaType",
    expected: '"type/subtype" naming the artifact bytes, e.g. "text/html"',
    observed: String(raw).slice(0, 80),
  })
}

const TARGET_EXPECTED = "a blob of program bytes, a #! shebang message, or a message with one fenced program whose body begins with #!"

/** The target fault carries the block's own story: which concept stands at
 * the pin and the mending act. A bare `observed` breeds the workaround
 * ritual (a live tape named a process record `code/…` and retried). */
const targetInvalid = (pin: string, block: Readonly<{ type: string; payload: unknown }>, role?: string): never => {
  if (block.type === PROCESS_TYPE) {
    let story = "process block"
    try {
      const record = decodeProcessPayload(block.payload as never)
      story = `process block (${record.event} record of ${record.process})`
    } catch {
      // The unreadable payload still teaches as a bare process block.
    }
    throw fault("sys_exec_target_invalid", {
      block: pin,
      observed: story,
      expected: TARGET_EXPECTED,
      mend: "a process block records a stream event of a running program, never program bytes — exec the program itself: a workspace file's exact bytes enter the graph as a blob through an import, or emit the program as a #! message",
    })
  }
  throw fault("sys_exec_target_invalid", {
    block: pin,
    observed: role !== undefined ? `${role} message` : block.type,
    expected: TARGET_EXPECTED,
    mend: "emit the program as an assistant message (#! text or one fenced #! program) and exec that, or exec a blob of exact program bytes",
  })
}

/** What Computer can actually load: a #! script or an ELF executable. */
const isProgramBytes = (bytes: Bytes): boolean =>
  (bytes[0] === 0x23 && bytes[1] === 0x21) || // "#!"
  (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) // ELF

export const programBytesOf = async (view: StepView, blobs: BlobStore, pin: string): Promise<Bytes> => {
  const block = await view.getBlock(pin as never)
  if (block === undefined) throw fault("block_not_found", { block: pin })
  if (block.type === BLOB_TYPE) {
    const descriptor = decodeBlobPayload(block.payload)
    const bytes = await blobs.get(descriptor.blob)
    if (bytes === undefined || bytes.byteLength !== descriptor.size) {
      throw fault("selected_blob_unavailable", { block: pin, blob: descriptor.blob })
    }
    if (!isProgramBytes(bytes)) {
      // A live tape spawned an HTML blob as sh: the launch acked, the shell
      // spat a syntax error, and the model diagnosed from the corpse. The
      // bytes' own first characters are the whole check — refuse with the
      // world in view instead of running garbage.
      throw fault("sys_exec_target_invalid", {
        block: pin,
        observed: `${descriptor.mediaType} blob (${new TextDecoder().decode(bytes.slice(0, 24)).replace(/\n[\s\S]*/, "")}…)`,
        expected: "program bytes: a #! script or an ELF executable",
        mend: "this blob is landed CONTENT, not a program — it needs no exec to exist; to land a typed copy of a workspace file, import it with its mediaType",
      })
    }
    return bytes
  }
  if (block.type === MESSAGE_TYPE) {
    const message = decodeMessage(block.payload)
    if (message.role === "system" || message.role === "user" || message.role === "assistant") {
      const program = projectMessageProgram(message)
      if (program !== undefined) return program
    }
  }
  throw fault("sys_exec_target_invalid", {
    block: pin,
    expected: "a blob, a #! shebang message, or one fenced program whose body begins with #!",
    mend: "an LLM prompt starts with sys_run, not sys_exec",
  })
}

export const execDef: SystoolDef = {
  contract: {
    name: SYS_EXEC,
    description:
      "Start an addressed program in Computer. at: a blob of program bytes, a #! shebang message, or a message with one fenced program. Returns process: ProcessId. Output flows back to this Head as process records; write stdin with sys_stdin; stop with sys_stop. stdin: optional BlockAddress written to the program's stdin at launch and then closed (one-shot input) — without it stdin stays open and a program reading stdin to end waits. stream: \"whole\" delivers the entire stdout as one immutable blob (exact artifact bytes) instead of newline records. mediaType: declared type of those artifact bytes (e.g. \"text/html\") — the blob wears it.",
    input: {
      type: "object",
      properties: {
        at: { description: "BlockAddress of the program" },
        args: { type: "array", items: { type: "string" }, description: "program arguments" },
        stdin: { description: "BlockAddress of one-shot stdin input: written at launch, then closed" },
        stream: { enum: ["lines", "whole"], description: "stdout framing; defaults to lines" },
        mediaType: { type: "string", description: 'declared "type/subtype" of the artifact bytes' },
      },
      required: ["at"],
    },
    success: "process",
    capability: "computer",
  },

  admit: async (ctx, input) => {
    if (!ctx.capabilities.computer) {
      throw fault("capability_missing", { capability: "computer" })
    }
    requireObjectInput(input, "sys_exec")
    const read = readExecInput(input)
    const record = read.value
    if (record["at"] === undefined) {
      throw fault("sys_exec_input_invalid", {
        expected: '{ at: BlockAddress, args?: string[], stdin?: BlockAddress, stream?: "lines" | "whole" }',
      })
    }
    decodeArgs(record["args"])
    decodeFraming(record["stream"])
    decodeArtifactType(record["mediaType"])
    const resolved = await resolveAt(ctx, record["at"])
    // Validate projectability now so a malformed program is refused with a
    // teaching fault instead of failing at dispatch.
    const block = await ctx.view.getBlock(resolved.pin)
    if (block === undefined) throw fault("block_not_found", { block: resolved.pin })
    if (block.type === MESSAGE_TYPE) {
      const message = decodeMessage(block.payload)
      if (message.role === "system" || message.role === "user" || message.role === "assistant") {
        if (projectMessageProgram(message) === undefined) {
          throw fault("sys_exec_target_invalid", {
            block: resolved.pin,
            expected: "a program: #! shebang text or one fenced program body beginning with #!",
            mend: "an LLM prompt starts with sys_run, not sys_exec",
          })
        }
      } else {
        targetInvalid(resolved.pin, block, message.role)
      }
    } else if (block.type !== BLOB_TYPE) {
      targetInvalid(resolved.pin, block)
    }
    const readings = [...read.readings, ...resolved.readings]
    if (record["stdin"] === undefined) {
      return { targets: { at: resolved.pin }, readings }
    }
    const stdin = await resolveAt(ctx, record["stdin"])
    return {
      targets: { at: resolved.pin, stdin: stdin.pin },
      readings: [...readings, ...stdin.readings],
    }
  },

  execute: async (ctx: ExecuteContext) => {
    if (!ctx.capabilities.computer) {
      throw fault("capability_missing", { capability: "computer" })
    }
    requireObjectInput(ctx.call.input, "sys_exec")
    // The same charitable reading admission used: the immutable call re-reads
    // deterministically, so admit and execute see one input.
    const record = readExecInput(ctx.call.input).value
    const pin = ctx.call.targets["at"]
    if (pin === undefined) throw fault("sys_exec_pin_missing", { call: ctx.call.id })
    const args = decodeArgs(record["args"])
    const program = await programBytesOf(ctx.view, ctx.blobs, pin)
    const framing = decodeFraming(record["stream"])
    const artifactType = decodeArtifactType(record["mediaType"])
    const pid = await ctx.services.launchPersistent(ctx.head, ctx.call.id, program, args, framing, artifactType)
    const stdinPin = ctx.call.targets["stdin"]
    if (stdinPin !== undefined) {
      // One-shot input: write the pinned bytes, then EOF — a read-to-end
      // program completes on its own instead of waiting on an open pipe.
      const session = ctx.processes.requireSession(processIdFromText(pid))
      const bytes = await materializePipeBytes(ctx.view, ctx.blobs, stdinPin)
      try {
        await session.writeStdin(bytes, ctx.signal)
        await session.closeStdin()
      } catch (error) {
        // The process is already running; the write outcome is uncertain.
        throw new SettleError("indeterminate", {
          code: "stdin_write_uncertain",
          detail: { process: pid, cause: error instanceof Error ? error.message : String(error) },
        })
      }
    }
    return { extension: { process: pid } }
  },
}
