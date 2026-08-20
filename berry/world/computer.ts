import type { Json } from "../tape/hash.ts"
import { clipChars, isJsonRecord, textOr } from "../tape/hash.ts"
import type { Draft } from "../tape/block.ts"
import { draftOf, idOf, textOfBody } from "../tape/block.ts"
import type { Bytes } from "../tape/bytes.ts"
import { concatBytes, descriptorOf } from "../tape/bytes.ts"
import type { BlockReader } from "../processor/fold.ts"
import type { Registers } from "../processor/registers.ts"
import type { Handler, HandlerOutcome } from "../processor/instructions.ts"
import { argsOf, failure, resolve, spelledOf } from "../processor/instructions.ts"
import type { ToolWire } from "../processor/instructions.ts"

/**
 * The computer (§8): a von Neumann machine as a DEVICE of the world,
 * never an atom of this machine. The port below is the channel interface
 * (1958): the composition drives it, the model never sees it — the model's
 * gesture is `run`, a user tool like any other, entering through the
 * privileged layer §4 already grants. Zero new record kinds, zero new
 * ISA gestures.
 *
 * Every law in this file was bought by a named incident on a live
 * predecessor tape — they are ported as axioms, never rediscovered.
 */

export type ProcessEvent =
  | Readonly<{ kind: "stdout"; bytes: Uint8Array }>
  | Readonly<{ kind: "stderr"; bytes: Uint8Array }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>

/** A program as the port receives it: the bytes plus the media type its
 * descriptor DECLARED — the sink never sniffs content (§8). */
export type Program = Readonly<{ bytes: Uint8Array; mediaType?: string }>

/** A program projected for the device: the bytes and the interpreter argv
 * prefix — empty means the materialized copy execs directly (#!, ELF).
 * The projection happens HERE, before the port call, so the interpreter
 * table keeps one consumer and the adapter execs mechanically. */
export type Launch = Readonly<{ bytes: Uint8Array; interpreter: readonly string[] }>

export interface Process {
  /** A program that never reads its stdin fills the pipe and the write
   * callback never fires — the lifetime signal is the way out, so an
   * aborted wait settles instead of wedging the step forever. */
  writeStdin(bytes: Uint8Array, signal: AbortSignal): Promise<void>
  closeStdin(): Promise<void>
  /** The transport of the child's truth: bytes as they came, the exit as
   * `close` reports it — the ONE source of terminal truth. The iterator
   * ends at the exit event. */
  events(): AsyncIterable<ProcessEvent>
  /** The group-liveness probe after exit: a shell that backgrounded
   * children and died leaves them running invisibly; the machine STATES
   * the fact instead of settling a silent ok over escapees. */
  lingers(): boolean
}

export interface Computer {
  /** Aborting `signal` ends the child's whole group — TERM, then KILL
   * after a grace: one stop mechanism, the lifetime signal. */
  spawn(launch: Launch, args: readonly string[], signal: AbortSignal): Promise<Process>
  /** The channel's INPUT side: land bytes at a relative path INSIDE
   * the computer's working directory (every segment plain — no name
   * walks out of the ring) — the road a tape payload takes into a
   * program's reach (the reverse of the ring's remount). Landing the
   * same name twice overwrites; content-addressed names never collide.
   * `aliases` are FURTHER names for the same payload, one inode, no
   * second copy — a live model reached for an attachment by its bare
   * hex while the file stood under the sender's name: both instincts
   * are real, so both spellings stand. */
  place(name: string, bytes: Uint8Array, aliases?: readonly string[]): void
}

/**
 * The one program contract: a program is `#!` bytes, an ELF image, or
 * bytes whose DECLARED media type names an interpreter argv here;
 * everything else is content. A live predecessor faulted a lawful Node
 * server twice for a missing `#!` while its own descriptor already said
 * `text/javascript`.
 */
const PROGRAM_INTERPRETERS: Readonly<{ [mediaType: string]: readonly string[] }> = {
  "text/javascript": ["node"],
  "text/x-python": ["python3"],
  "application/x-sh": ["bash"],
}

const utf8 = new TextEncoder()

/** The one default inline ceiling for program output — text up to this
 * size is context material; beyond it (or binary) the payload rides the
 * plane and the record carries the descriptor. One spelling: the bounded
 * run and the session manager both read it, so the two roads cannot
 * disagree on where the plane begins. */
export const INLINE_LIMIT = 64 * 1024

/** The projection: `#!` and ELF exec directly; declared types exec through
 * the one table; anything else is not a program — undefined, and the
 * caller teaches with the clip. */
export const launchOf = (program: Program): Launch | undefined => {
  const bytes = program.bytes
  const shebang = bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21
  const elf = bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46
  if (shebang || elf) return { bytes, interpreter: [] }
  const interpreter = program.mediaType === undefined ? undefined : PROGRAM_INTERPRETERS[program.mediaType]
  return interpreter === undefined ? undefined : { bytes, interpreter }
}

/**
 * One line at the run door IS a command — the gesture itself declares
 * EXECUTE, there is no prompt route to protect. A control operator or
 * redirection needs the shell ALIVE for the whole line — exec would
 * replace it at the first simple command: a live ticker
 * `sleep 180 && echo "TICK"` became bare sleep and exited wordless. A
 * simple command execs and appends args; an operator line runs as the
 * shell script it is. A live model was once REFUSED this projection by a
 * hint dictating it verbatim and burned passes on throwaway wrapper
 * scripts — a deterministic hint is the machine's own job to perform.
 */
export const commandProgram = (line: string): Program => ({
  bytes: utf8.encode(/[;&|<>()]/.test(line) ? `#!/bin/sh\n${line}\n` : `#!/bin/sh\nexec ${line} "$@"\n`),
})

/**
 * The seal over the environment, composed once by the composition: the
 * host's environment minus every handle the composition itself consumes —
 * `BERRY_*` and `LOG*` by prefix, the provider keys by their catalog
 * names (derived, never hand-enumerated). A live model wrote the
 * canonical `process.env.PORT || 3000`, inherited the machine's own port
 * and died EADDRINUSE against the machine's own door twice — a fallback
 * hint can never beat an inherited override it cannot see.
 */
export const sealedEnv = (
  host: Readonly<{ [name: string]: string | undefined }>,
  consumed: Iterable<string>,
): Readonly<{ [name: string]: string }> => {
  const secret = new Set(consumed)
  const out: { [name: string]: string } = {}
  for (const [name, value] of Object.entries(host)) {
    if (value === undefined || secret.has(name)) continue
    if (name.startsWith("BERRY_") || name.startsWith("LOG")) continue
    out[name] = value
  }
  return out
}

/** The fault dictates the deterministic mend (a hint the machine could
 * perform it must spell exactly): a live smoke burned two passes quoting
 * multi-line `python3 -c` payloads before finding the #! road unaided. */
const PROGRAM_HINT =
  "a program is ONE command line, a #! text (a multi-line program runs as sent when its FIRST line is #! — e.g. #!/usr/bin/env python3), a typed bytes descriptor (text/javascript, text/x-python, application/x-sh), or an ELF; multi-line text without #! is never guessed into a program"

/** The one road from a spelled value to a program. The face is the
 * program's readable identity for a registry line: a command line spells
 * itself, a #! text its first line, a descriptor its declared type (two
 * ids differing only in a hash tail read as one to a model — a live line
 * spawned the same daemon twice off the ids alone). */
const resolveProgram = (
  read: BlockReader,
  registers: Registers,
  plane: Bytes,
  spelled: string,
): Readonly<{ resolved: Readonly<{ program: Program; face: string }> } | { refused: HandlerOutcome }> => {
  const firstLine = (text: string): string => (text.split("\n", 1)[0] ?? "").slice(0, 80)
  const target = resolve(read, registers, spelled)
  if (target !== undefined) {
    const block = read(target)
    if (block === undefined) return { refused: failure("block_unknown", { observed: target }) }
    if (block.body.kind === "bytes") {
      if (!plane.has(block.body.blob)) {
        return { refused: failure("blob_shredded", { observed: block.body.blob, hint: "the payload's key is dead; the descriptor stands as its tombstone" }) }
      }
      return { resolved: { program: { bytes: plane.read(block.body.blob), mediaType: block.body.mediaType }, face: block.body.mediaType } }
    }
    const text = textOfBody(block.body)
    return { resolved: { program: { bytes: utf8.encode(text) }, face: firstLine(text) } }
  }
  const line = spelled.trim()
  if (line !== "" && !line.includes("\n") && !line.startsWith("#!")) {
    return { resolved: { program: commandProgram(line), face: firstLine(line) } }
  }
  return { resolved: { program: { bytes: utf8.encode(spelled) }, face: firstLine(spelled) } }
}

/**
 * The one reader of a program gesture's call — run and spawn read through
 * here, so the two gestures can never disagree on what a program is, how
 * arguments ride, or how the refusals teach. A bare string is the
 * program (the charitable read); `expected` is the gesture's own
 * teaching for a missing one.
 */
export const readProgramCall = (
  read: BlockReader,
  registers: Registers,
  plane: Bytes,
  args: Json,
  expected: string,
): Readonly<{ refused: HandlerOutcome } | { launch: Launch; face: string; argv: readonly string[]; note?: string }> => {
  const input = argsOf(args)
  const spelled = spelledOf(args, "program")
  if (spelled === undefined) return { refused: failure("program_missing", { expected }) }
  const argv = Array.isArray(input["args"]) ? input["args"].filter((held): held is string => typeof held === "string") : []
  const road = resolveProgram(read, registers, plane, spelled)
  if ("refused" in road) return road
  const launch = launchOf(road.resolved.program)
  if (launch === undefined) {
    return { refused: failure("program_not_executable", { observed: clipChars(road.resolved.program.bytes, 24), hint: PROGRAM_HINT }) }
  }
  const note = typeof input["input"] === "string" ? input["input"] : undefined
  return { launch, face: road.resolved.face, argv, ...(note === undefined ? {} : { note }) }
}

/** The one named fault of a launch that failed, whichever errno road the
 * error took — never a fabricated exit. */
export const spawnFailure = (error: unknown): HandlerOutcome =>
  failure("process_spawn_failed", {
    observed: String(error instanceof Error ? error.message : error).slice(0, 200),
    hint: "the program or its interpreter could not be executed on this host",
  })

/**
 * The channel's input side, read once for run and spawn: `files` names
 * tape payloads (bytes descriptors — an attachment's address, a bound
 * name), each landing in the workspace under the FILE NAME the caller
 * gives it, before the program runs. The map's shape IS the law: a
 * `sha256:…` address is the language processor's own memory address —
 * the tape's and the plane's — and the computer's filesystem is a
 * DIFFERENT machine's memory, speaking file names; an address never
 * crosses as a name (a hex-named twin once taught a live model to
 * spell /tmp/<hex>.mp4 at the computer and hunt the filesystem for
 * it). Returns the landed names; a refusal teaches per file.
 */
export const materializeFiles = (
  read: BlockReader,
  registers: Registers,
  plane: Bytes,
  computer: Computer,
  args: Json,
): Readonly<{ refused: HandlerOutcome } | { placed: readonly string[] }> => {
  const spelled = argsOf(args)["files"]
  if (spelled === undefined) return { placed: [] }
  const FILES_EXPECTED = 'files: { "clip.mp4": "sha256:… or a bound name", … } — each tape payload lands under the file name you give it'
  if (!isJsonRecord(spelled) || Object.values(spelled).some((held) => typeof held !== "string")) {
    return { refused: failure("files_invalid", { expected: FILES_EXPECTED }) }
  }
  const placed: string[] = []
  for (const [name, address] of Object.entries(spelled as { readonly [name: string]: string })) {
    const target = resolve(read, registers, address)
    const block = target === undefined ? undefined : read(target)
    if (target === undefined || block === undefined) {
      return { refused: failure("file_unknown", { observed: address.slice(0, 80), expected: "the address or bound name of a bytes descriptor (an attachment)" }) }
    }
    if (block.body.kind !== "bytes") {
      return { refused: failure("file_not_bytes", { observed: block.body.kind, hint: "files names bytes descriptors — the payloads attachments and downloads stand as" }) }
    }
    if (!plane.has(block.body.blob)) {
      return { refused: failure("blob_shredded", { observed: block.body.blob, hint: "the payload's key is dead; the descriptor stands as its tombstone" }) }
    }
    try {
      computer.place(name, plane.read(block.body.blob))
    } catch {
      return { refused: failure("files_invalid", { observed: name.slice(0, 80), expected: FILES_EXPECTED }) }
    }
    placed.push(name)
  }
  return { placed }
}

/**
 * The one telling of a finished program — run's pair and a spawn that
 * died within its watch speak through here, so the two gestures cannot
 * disagree on how an exit reads. Inline text is context material; large
 * or binary output goes to the PLANE and the fact spells the
 * descriptor's address as a json string — the pair commits before the
 * appends, so a typed edge could only point at what is not yet written.
 * Escapees are stated, never settled over with a silent ok.
 */
export const exitFact = (
  plane: Bytes,
  inlineLimit: number,
  out: readonly Uint8Array[],
  err: readonly Uint8Array[],
  exit: Readonly<{ code: number | null; signal: string | null }>,
  lingers: boolean,
): Readonly<{ value: { readonly [key: string]: Json }; appends: readonly Draft[] }> => {
  const appends: Draft[] = []
  const streamFact = (chunks: readonly Uint8Array[]): Json | undefined => {
    const whole = concatBytes(chunks)
    if (whole.length === 0) return undefined
    const text = textOr(whole)
    if (text !== undefined && whole.length <= inlineLimit) return text
    const descriptor = descriptorOf(plane, whole, text === undefined ? "application/octet-stream" : "text/plain; charset=utf-8", "process")
    appends.push(descriptor)
    return { record: idOf(descriptor) as string, size: whole.length, head: clipChars(whole, 400) }
  }
  const stdout = streamFact(out)
  const stderr = streamFact(err)
  return {
    value: {
      exit: { code: exit.code, signal: exit.signal },
      ...(stdout === undefined ? {} : { stdout }),
      ...(stderr === undefined ? {} : { stderr }),
      ...(lingers ? { lingers: true } : {}),
    },
    appends,
  }
}

/**
 * run: the bounded gesture — spawn, feed stdin, drain to exit, one pair.
 * The wall-clock budget is the ONE new atom of time: without it an
 * eternal program wedges the step (the eternal-callee lesson, already
 * closed on cycles — this is its wall-clock twin). Framing needs no
 * bridges at all: one drain to exit, whole-stream decode at the end.
 */
/** The instrument's wire, resident with its handler — control rides the
 * code, never the partition (the ring is content, writable by programs). */
export const RUN_WIRE: ToolWire = {
  "name": "run",
  "description": "Run a program on the host computer, bounded: spawn, feed input to stdin, drain to exit, one result. program is the address or name of a typed bytes descriptor (text/javascript, text/x-python, application/x-sh), a #! text — a multi-line program runs AS SENT when its first line is #! (e.g. #!/usr/bin/env python3), the simplest road for any script — or ONE shell command line (args ride as $1…; a line with ; & | < > ( ) runs as a shell script). Programs run in the machine's workspace (the disk/workspace partition): files they write appear in the tree with this gesture's own outcome — load them by path (disk/workspace/…), never hunt the filesystem for them. A TAPE payload (an attachment, a downloaded record) reaches the program through files: { \"clip.mp4\": \"sha256:…\" } — each bytes descriptor lands in the workspace under the file name YOU give it, before the program runs; spell exactly that name as the program's file argument. A sha256 address is tape memory, never a file name — the computer's filesystem speaks file names only. Multi-line text without #! is never guessed into a program. The result is { exit: { code, signal }, ms, stdout?, stderr?, files?, lingers? }: a non-zero exit is a fact, not a fault; output beyond the inline ceiling lands on the byte plane and the field carries { record, size, head } instead of text. A program that outlives the run budget is ended (TERM then KILL) and the result teaches run_budget_exhausted with what stood.",
  "parameters": {
    "type": "object",
    "properties": {
      "program": {
        "type": "string",
        "description": "address, name, #! text, or one command line"
      },
      "args": {
        "type": "array",
        "items": {
          "type": "string"
        },
        "description": "arguments handed to the program"
      },
      "input": {
        "type": "string",
        "description": "fed to the program's stdin, then stdin closes"
      },
      "files": {
        "type": "object",
        "additionalProperties": {
          "type": "string"
        },
        "description": "tape payloads for the program to read, as { \"file name\": \"sha256:… or bound name\" } — each lands in the workspace under the file name you give it before the program runs"
      }
    },
    "required": [
      "program"
    ]
  }
}

export const computerRun = (
  seat: Readonly<{ computer: Computer; bytes: Bytes; budgetMs?: number; inlineLimit?: number }>,
): Handler => {
  const budgetMs = seat.budgetMs ?? 120_000
  const inlineLimit = seat.inlineLimit ?? INLINE_LIMIT
  return async ({ read, registers, args, signal }) => {
    const gesture = readProgramCall(read, registers, seat.bytes, args,
      'run { program: address | name | one-line command, args?: ["…"], input?: "fed to stdin" }')
    if ("refused" in gesture) return gesture.refused
    // the channel's input side: named payloads land in the workspace
    // BEFORE the program runs — the gesture already spelled their paths
    const landed = materializeFiles(read, registers, seat.bytes, seat.computer, args)
    if ("refused" in landed) return landed.refused

    const started = Date.now()
    const life = new AbortController()
    const cut = setTimeout(() => life.abort(), budgetMs)
    // the operator's cut rides the turn's lifetime signal beside the
    // budget — a bounded gesture must still be cuttable from the console
    const onCut = (): void => life.abort()
    signal?.addEventListener("abort", onCut, { once: true })
    const release = (): void => {
      clearTimeout(cut)
      signal?.removeEventListener("abort", onCut)
    }
    let child: Process
    try {
      child = await seat.computer.spawn(gesture.launch, gesture.argv, life.signal)
    } catch (error) {
      release()
      return spawnFailure(error)
    }

    // feed rides beside the drain — sequencing them would deadlock on
    // pipe backpressure (child blocked writing while we block feeding);
    // a program is free to exit without reading its pipe (EPIPE is not news)
    void (async () => {
      try {
        if (gesture.note !== undefined && gesture.note !== "") await child.writeStdin(utf8.encode(gesture.note), life.signal)
        await child.closeStdin()
      } catch {
        /* the exit carries the truth */
      }
    })()

    const out: Uint8Array[] = []
    const err: Uint8Array[] = []
    let exit: Readonly<{ code: number | null; signal: string | null }> = { code: null, signal: null }
    for await (const event of child.events()) {
      if (event.kind === "stdout") out.push(event.bytes)
      else if (event.kind === "stderr") err.push(event.bytes)
      else exit = event
    }
    release()

    const death = exitFact(seat.bytes, inlineLimit, out, err, exit, child.lingers())
    const fact = { ...death.value, ms: Date.now() - started, ...(landed.placed.length === 0 ? {} : { files: [...landed.placed] }) }
    if (signal?.aborted) {
      return {
        content: failure("run_interrupted", {
          ...fact,
          hint: "the operator cut this turn; the machine ended the program's whole group — TERM, then KILL; what stood before the cut is here",
        }).content,
        appends: death.appends,
      }
    }
    if (life.signal.aborted) {
      return {
        content: failure("run_budget_exhausted", {
          ...fact,
          budgetMs,
          hint: "the program outlived the run budget; the machine ended its whole group — TERM, then KILL; what stood before the cut is here",
        }).content,
        appends: death.appends,
      }
    }
    // a non-zero exit is a FACT, never a fault: the machine reports, the
    // model judges
    return { content: [{ kind: "json", value: fact }], appends: death.appends }
  }
}
