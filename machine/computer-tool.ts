import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, fault } from "../core/fault.ts"
import type { BlockId, Bytes } from "../core/codec.ts"
import { CODEC } from "../core/codec.ts"
import type { BundleMeasure } from "../core/bundle.ts"
import { encodeBundle, measureBundle } from "../core/bundle.ts"
import type { Block } from "../core/block.ts"
import type { HeadName, ProcessId } from "../core/names.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import { decodeMessage } from "../core/message.ts"
import { materializePipe, projectProgram } from "./projection.ts"
import type { MaterializeSource } from "./projection.ts"
import { mintTree } from "../core/tree.ts"
import type { ProcessManager, BoundedExit, BoundedUnit, LaunchBoundary } from "./process-manager.ts"
import { utf8, utf8Strict } from "../core/codec.ts"

/** §10.9: the call's own gist — tool name and clipped input — as the
 * process face; a run that cannot read its call states nothing and the
 * registry falls back to the program's face. */
const callFace = (call: Block): string => {
  try {
    const message = decodeMessage(call.payload)
    if (message.role !== "tool_call") return ""
    return `${message.tool} ${JSON.stringify(message.input ?? {})}`
  } catch {
    return ""
  }
}

export type ComputerToolDeps = Readonly<{
  manager: ProcessManager
  /** §16.1 THE STEP IS THE ONE APPENDER: the engine READS the record —
   * the commit-capable port never enters; its writes ride the returned
   * outcome or the manager's own delivery road (§11). */
  snapshot: () => Promise<RecordSnapshot>
  blobs: BlobStore
  ownHead: HeadName
  call: Block
  implementation: BlockId
  input: JsonValue
  /** §14.13: THE POINTER READER over the caller's view — resolves a
   * whole-field `graph:` pointer to its block, `undefined` for every
   * other string; dispatch supplies it, so resolution and the call
   * read one snapshot. */
  pointer: (text: string) => BlockId | undefined
  /** The declared descriptor — launch-boundary declarations only (§14.1);
   * it selects no engine and grants nothing. */
  descriptor: JsonValue
  /** §11.12: the composition wall budget; omitted means the wait has no
   * detach and lasts to the recorded terminal. */
  budgetMs?: number
  /** §7.10: aborting cancels this wait and requests a stop; the drain
   * continues to the exit record. */
  signal: AbortSignal
}>

/** §11.11: ordered loose parts and the full ordered parent list — kept on
 * every outcome (per unit descriptor before record, the terminal process
 * block last), so evidence never vanishes. */
type Collected = Readonly<{ parts: readonly JsonValue[]; parents: readonly BlockId[] }>

/** §14.13: what the stdin payload actually carried — under the closure
 * form, the §5.6 measure of the bundle that left through the pipe. On
 * success it rides the result's extension; on a process exit it rides
 * the fault's detail (§14.10 — the refusal is where the teaching
 * matters most: a letter measuring the sender's whole line means the
 * sender rooted at its tip). The failed-result shape is closed (§14.9),
 * so the fault detail is the fact's one lawful seat there. */
type PayloadFact = Readonly<{ payload?: Readonly<{ closure: BundleMeasure }> }>

/** §14.13: the insertions the machine performed on the input document —
 * the ack's WORLD: which text actually reached the program. Rides ok
 * results; a process exit restates it inside the fault detail. */
type InsertionFact = Readonly<{ materialized?: Readonly<{ [field: string]: MaterializedInsertion }> }>

export type OperationError = Readonly<{ status: "error"; code: string; message: string; detail?: JsonValue }>

/** §11.11: a framed success — `files` pairs every path with its block;
 * `tree` carries the one minted manifest, its id the one address. A tree
 * without its manifest block is unrepresentable. */
export type Framed =
  | Readonly<{ kind: "files"; files: Readonly<{ [path: string]: BlockId }> }>
  | Readonly<{ kind: "tree"; manifest: Block }>

/** §14.13: the one exit-fact shape — the same form whether it rides an
 * ok extension (a supervising tool's `exit: "data"` lane) or a fault
 * detail (a tool's own refusal); `output` states a silent run's
 * silence, `lingering` states the escapees a dead shell left behind. */
export type ExitFact = Readonly<{ code: number | null; signal: string | null; output?: string; lingering?: string }>

/** §11.12: the statement over a shell's surviving group — a silent ok
 * over escapees taught a live line to lose daemon after daemon. */
const LINGER_NOTE =
  "the command exited but processes it backgrounded STILL RUN in its group — invisible orphans: they write no records, appear in no register, and nothing stops them but host tools; a process meant to LIVE is sys_spawn's business (its command line alone suffices)"

/** The illegal shapes have no representation: `ok` carries no fault and a
 * detach always names its process (§11.12); every non-ok carries its
 * fault (§14.9) — so a failed, cancelled or detached call can only keep
 * the loose parts (§11.11). */
export type ComputerToolOutcome =
  | (Collected &
      PayloadFact &
      InsertionFact &
      Readonly<{
        status: "ok"
        detached?: Readonly<{ process: ProcessId }>
        framed?: Framed
        exit?: ExitFact
        operation?: OperationError
      }>)
  | (Collected & Readonly<{ status: "fault" | "cancelled" | "indeterminate"; fault: Fault }>)

/** §11.7: the launch boundary read charitably from the descriptor —
 * `stream` selects the byte-bearing stream, `mediaType` states the type,
 * `mediaTypeFrom` names the call-input field whose string value supplies
 * it, `files`/`tree` declare file framing (`tree` subsumes `files` when
 * both stand); anything else defaults, never guessed from content. */
/** §14.13: the exit lane read from the descriptor — `exit: "data"`
 * declares the tool SUPERVISES a foreign program, so the recorded exit
 * is part of the ANSWER (a probe's non-zero status is the answer "no"),
 * the same reading the persistent path always gave exit records; the
 * call faults only when the tool itself cannot run. Without the
 * declaration the exit IS the verdict — a tool's own refusal. A live
 * shell probe (`ls <missing> 2>/dev/null`, exit 2) wore a red
 * process_exit fault the operator read as a broken tool: one event,
 * two faces, depending on nothing but the budget clock. */
const exitIsData = (descriptor: JsonValue): boolean => isJsonObject(descriptor) && descriptor["exit"] === "data"
const exitReportsOperation = (descriptor: JsonValue): boolean => isJsonObject(descriptor) && descriptor["exit"] === "operation"

const operationReport = (settled: readonly BoundedUnit[]): OperationError | undefined | "ambiguous" => {
  const reports: OperationError[] = []
  for (const unit of settled) {
    const output = unit.output
    const raw = isJsonObject(output) && output["kind"] === "text" && typeof output["text"] === "string"
      ? output["text"].trim()
      : undefined
    if (raw === undefined || !raw.startsWith("{")) continue
    let parsed: JsonValue
    try {
      parsed = JSON.parse(raw) as JsonValue
    } catch {
      continue
    }
    if (!isJsonObject(parsed) || Object.keys(parsed).join(",") !== "operation" || !isJsonObject(parsed["operation"])) continue
    const operation = parsed["operation"]
    const keys = Object.keys(operation).sort().join(",")
    if (keys !== "code,message,status" && keys !== "code,detail,message,status") continue
    if (
      operation["status"] !== "error" ||
      typeof operation["code"] !== "string" ||
      !/^[a-z][a-z0-9_]{0,63}$/.test(operation["code"]) ||
      typeof operation["message"] !== "string" ||
      operation["message"].length === 0
    ) continue
    reports.push({
      status: "error",
      code: operation["code"],
      message: operation["message"],
      ...(operation["detail"] === undefined ? {} : { detail: operation["detail"] as JsonValue }),
    })
  }
  return reports.length === 0 ? undefined : reports.length === 1 ? reports[0] : "ambiguous"
}

const readBoundary = (descriptor: JsonValue, input: JsonValue): LaunchBoundary => {
  const declared = isJsonObject(descriptor) ? descriptor : {}
  const stream = declared["stream"] === "stderr" ? "stderr" : "stdout"
  let mediaType = typeof declared["mediaType"] === "string" ? declared["mediaType"] : undefined
  const from = declared["mediaTypeFrom"]
  if (mediaType === undefined && typeof from === "string" && isJsonObject(input) && typeof input[from] === "string") {
    mediaType = input[from] as string
  }
  const framing = declared["tree"] === true ? "tree" : declared["files"] === true ? "files" : undefined
  return {
    stream,
    ...(mediaType === undefined ? {} : { mediaType }),
    ...(framing === undefined ? {} : { framing }),
  }
}


/** §14.13: one insertion the machine performed on the input document,
 * stated as a fact wherever the caller reads — the pointer the field
 * carried and the size of the text it became. A live model passed a
 * digest in a PATH field, the insertion silently rewrote it into 1587
 * chars of source, and only the program's own ENOENT teaching rescued
 * the pass: the machine states its own act instead of relying on luck. */
export type MaterializedInsertion = Readonly<{ pointer: string; chars: number }>
type MaterializedLog = { [field: string]: MaterializedInsertion }

/**
 * §14.13: the ONE insertion seam. A program is graph-blind, so the
 * machine's address vocabulary used to die at its input document: a
 * live model named an image's canonical id as write_file content and
 * the workspace received 71 bytes of text. Here — and only here — a string
 * field that IS a `graph:` pointer materializes through the one §11.15
 * pipe reading into the text the program receives; the call block keeps
 * the pointer, so nothing is retyped into the record, and every firing
 * lands in the log the result states. Binary bytes cannot ride a JSON
 * string — the fault names the bytes road instead of minting mojibake.
 * Every other value passes verbatim.
 */
const materializeInput = async (
  input: JsonValue,
  pointer: (text: string) => BlockId | undefined,
  source: MaterializeSource,
  log: MaterializedLog,
  path: string,
): Promise<JsonValue> => {
  if (typeof input === "string") {
    const block = pointer(input)
    if (block === undefined) return input
    const bytes = await materializePipe(source, block)
    try {
      const text = utf8Strict.decode(bytes)
      log[path.length === 0 ? "$" : path] = { pointer: input, chars: text.length }
      return text
    } catch {
      throw fault("graph_pointer_not_text", {
        pointer: input,
        bytes: bytes.byteLength,
        hint: "binary bytes cannot ride a JSON string field; write bytes to the workspace with write_file — its content field carries text AND bytes by pointer; to feed bytes into a live process, sys_stdin this address with end: true",
      })
    }
  }
  if (Array.isArray(input)) {
    return Promise.all(input.map((item, at) => materializeInput(item, pointer, source, log, `${path}[${at}]`)))
  }
  if (isJsonObject(input)) {
    const out: { [key: string]: JsonValue } = {}
    for (const [key, value] of Object.entries(input)) {
      out[key] = await materializeInput(value, pointer, source, log, path.length === 0 ? key : `${path}.${key}`)
    }
    return out
  }
  return input
}

/** §14.13: the payload declaration read charitably — `stdin: "<field>"`
 * is the byte form (the §11.15 materialization); the object form
 * `stdin: { field, form: "closure" }` declares that the field's pointer
 * materializes as the §5.6 bundle bytes of the pinned block, so a
 * program with network capability can carry a whole closure outward
 * without Berry gaining a URL writer — programs receive bytes only
 * through their own pipes (§10.6), and this is the pipe's one lawful
 * closure reading. */
type PayloadDeclaration = Readonly<{ field: string; form: "bytes" | "closure" }>

const readPayloadDeclaration = (descriptor: JsonValue): PayloadDeclaration | undefined => {
  const declared = isJsonObject(descriptor) ? descriptor["stdin"] : undefined
  if (typeof declared === "string") return { field: declared, form: "bytes" }
  if (isJsonObject(declared) && typeof declared["field"] === "string") {
    return { field: declared["field"], form: declared["form"] === "closure" ? "closure" : "bytes" }
  }
  return undefined
}

/**
 * §14.13: the stdin frame. Without a payload declaration the input IS
 * one canonical JSON document. A descriptor may declare ONE payload
 * field (`stdin: "<field>"`): the document — payload field stripped —
 * rides the FIRST LINE (canonical JSON is one line), and the payload's
 * bytes follow RAW: a literal string as UTF-8, a pointer as the §11.15
 * materialization, text or binary alike. The JSON-string constraint
 * stops at the line, so bytes need no encoding — base64 died unminted,
 * and the cat > "$1" ritual died for files. Under the closure form the
 * payload pointer materializes as the pinned block's §5.6 bundle —
 * byte-identical to the closure door's own answer for the same root.
 */
const composeStdin = async (
  input: JsonValue,
  descriptor: JsonValue,
  pointer: (text: string) => BlockId | undefined,
  source: MaterializeSource,
): Promise<Readonly<{ bytes: Bytes; closure?: BundleMeasure; materialized: Readonly<MaterializedLog> }>> => {
  const declared = readPayloadDeclaration(descriptor)
  // §14.13: the log covers the input DOCUMENT's insertion seam; the
  // declared payload field is the author's explicit lane and states its
  // own facts (the closure measure) — never mixed into this log.
  const log: MaterializedLog = {}
  if (declared === undefined || !isJsonObject(input)) {
    return { bytes: CODEC.bytes(await materializeInput(input, pointer, source, log, "")), materialized: log }
  }
  const { [declared.field]: payload, ...rest } = input as { [key: string]: JsonValue }
  const doc = CODEC.bytes(await materializeInput(rest, pointer, source, log, ""))
  const carried: Readonly<{ bytes: Bytes; closure?: BundleMeasure }> =
    declared.form === "closure" ? await closurePayloadBytes(payload, pointer, source) : { bytes: await payloadBytes(payload, pointer, source) }
  const framed = new Uint8Array(doc.byteLength + 1 + carried.bytes.byteLength)
  framed.set(doc, 0)
  framed[doc.byteLength] = 0x0a
  framed.set(carried.bytes, doc.byteLength + 1)
  return { bytes: framed, ...(carried.closure === undefined ? {} : { closure: carried.closure }), materialized: log }
}

/** The payload reading is TOTAL: absent — empty bytes; a pointer — the
 * §11.15 materialization (binary welcome); any other string — its
 * UTF-8; any other JSON — its canonical bytes. */
const payloadBytes = async (
  payload: JsonValue | undefined,
  pointer: (text: string) => BlockId | undefined,
  source: MaterializeSource,
): Promise<Bytes> => {
  if (payload === undefined) return new Uint8Array(0)
  if (typeof payload === "string") {
    const block = pointer(payload)
    if (block !== undefined) return materializePipe(source, block)
    return utf8.encode(payload)
  }
  return CODEC.bytes(payload)
}

/** §14.13 the closure form: the declaration is explicit intent, so a
 * value that names no block refuses toward the pointer — a literal can
 * never be a closure, and a silent degrade would feed a peer garbage.
 * The §5.6 measure of what left rides back beside the bytes, because
 * the sender's one chance to see the cost of its root is this result. */
const closurePayloadBytes = async (
  payload: JsonValue | undefined,
  pointer: (text: string) => BlockId | undefined,
  source: MaterializeSource,
): Promise<Readonly<{ bytes: Bytes; closure: BundleMeasure }>> => {
  const block = typeof payload === "string" ? pointer(payload) : undefined
  if (block === undefined) {
    throw fault("payload_not_closure", {
      observed: typeof payload,
      expected: "the tool declares a closure payload: the field names the root block",
      hint: "send the root's sha256:… id (or graph:<standing key>) in the payload field; the bundle bytes follow the input line raw",
    })
  }
  return {
    bytes: await encodeBundle((id) => source.block(id), (blob) => source.blobBytes(blob), [block]),
    closure: measureBundle((id) => source.block(id), [block]),
  }
}

/**
 * The Computer callee (§14.13): no Head. The input is written once as
 * canonical JSON and stdin closes; only `code: 0, signal: null`
 * succeeds; every other exit faults with the same projection, keeping
 * the ordered parts as diagnostics (§14.9). A call that outlives the
 * budget detaches (§11.12): the same session and drain switch to
 * persistent per-frame delivery and the call settles `ok` with the
 * output so far plus `process` and `detached: true` — nothing is killed
 * and nothing hangs. An abort requests a stop while the drain continues
 * to its exit record (§7.10) and the call keeps the loose parts
 * (§11.11); a lost terminal settles `indeterminate`, because an
 * uncertain Computer effect is never replayed (§14.15).
 */
export const runComputerTool = async (deps: ComputerToolDeps): Promise<ComputerToolOutcome> => {
  const boundary = readBoundary(deps.descriptor, deps.input)
  let run
  let stdin: Awaited<ReturnType<typeof composeStdin>>
  try {
    const at = await deps.snapshot()
    const source: MaterializeSource = { block: (id) => at.block(id), blobBytes: (blob) => deps.blobs.get(blob) }
    const program = await projectProgram(source, deps.implementation)
    // §14.13: pointers materialize BEFORE the launch — a bad address
    // faults the call with no process ever spawned.
    stdin = await composeStdin(deps.input, deps.descriptor, deps.pointer, source)
    // §10.9: the process face is the CALL — tool name and input gist —
    // because every run of one tool shares the same body text.
    run = await deps.manager.launchBounded(deps.ownHead, deps.call.id, program, boundary, callFace(deps.call))
  } catch (error) {
    return { status: "fault", parts: [], parents: [], fault: asFault(error, "exec_failed") }
  }
  // §14.13: the payload fact the ok arms below wear — what the pipe
  // actually carried, stated where the sender reads; the process-exit
  // arm restates it inside its fault detail instead (closed shape).
  const carried: PayloadFact = stdin.closure === undefined ? {} : { payload: { closure: stdin.closure } }
  // §14.13: the insertions performed on the input document — the same
  // seat, the same law: the caller reads what the machine did to its
  // fields, on success and on the program's refusal alike.
  const inserted: InsertionFact = Object.keys(stdin.materialized).length === 0 ? {} : { materialized: stdin.materialized }

  // §14.13: written once, then EOF; the recorded exit is the one verdict,
  // so a torn pipe is not — the program may still succeed without input.
  // The feed runs UNDER the same budget and signal as the wait: a
  // program that never reads its stdin can detach or cancel, never
  // wedge the Step (§7.10).
  const feed = run
    .write(stdin.bytes, deps.signal)
    .then(
      () => run.closeStdin(),
      () => run.closeStdin(),
    )
    .catch(() => undefined)

  const verdict = await raceVerdict(run.terminal, deps.budgetMs, deps.signal)
  void feed
  if (verdict.kind === "budget") {
    // §11.12: the flip serializes with the sink — a unit mid-commit at
    // the wall finishes into the snapshot below, every later unit takes
    // the persistent delivery path; records keep arriving on the
    // launching Head, sys_stop ends the stream.
    await run.detach()
    const { parts, parents } = looseParts(run.collected())
    return { status: "ok", parts, parents, detached: { process: run.id }, ...carried, ...inserted }
  }
  const settled = run.collected()
  const { parts, parents } = looseParts(settled)
  if (verdict.kind === "aborted") {
    // §7.10: cancelling a Computer-backed tool requests a stop while the
    // drain continues to its exit record; the call keeps the loose parts
    // (§11.11) and never waits on the grace period.
    void deps.manager.stop(run.id).catch(() => undefined)
    return {
      status: "cancelled",
      parts,
      parents,
      fault: {
        code: "call_interrupted",
        detail: { process: run.id, hint: "a stop was requested; the drain continues to its exit record" },
      },
    }
  }
  if (verdict.exit.kind === "lost") {
    return {
      status: "indeterminate",
      parts,
      parents,
      fault: { code: "process_lost", detail: { process: run.id, hint: "no exit was observed; treat the effect as unknown" } },
    }
  }
  const clean = verdict.exit.code === 0 && verdict.exit.signal === null
  const reported = exitReportsOperation(deps.descriptor) ? operationReport(settled) : undefined
  if (exitReportsOperation(deps.descriptor) && clean && reported !== undefined) {
    return {
      status: "fault",
      parts,
      parents,
      fault: {
        code: "operation_protocol_invalid",
        detail: { reason: "an operation error report must exit non-zero", reports: reported === "ambiguous" ? "multiple" : 1 },
      },
    }
  }
  if (exitReportsOperation(deps.descriptor) && !clean && verdict.exit.signal === null && reported !== undefined && reported !== "ambiguous") {
    return {
      status: "ok",
      parts,
      parents,
      operation: reported,
      exit: { code: verdict.exit.code, signal: null },
      ...carried,
      ...inserted,
    }
  }
  if (clean || exitIsData(deps.descriptor)) {
    // §14.13: under the exit-data lane the status ALWAYS rides the ok —
    // one shape, never absence-guessing; an unclean silent run states
    // its silence here exactly as the fault detail does below.
    const exit: Readonly<{ exit?: ExitFact }> = exitIsData(deps.descriptor)
      ? {
          exit: {
            code: verdict.exit.code,
            signal: verdict.exit.signal,
            ...(clean || parts.length > 0 ? {} : { output: "the run emitted nothing before this exit — the status is its only word" }),
            ...(verdict.exit.lingering === true ? { lingering: LINGER_NOTE } : {}),
          },
        }
      : {}
    if (boundary.framing === undefined) return { status: "ok", parts, parents, ...exit, ...carried, ...inserted }
    // §11.7/§11.11: the later unit wins its path — a program may rewrite
    // a file — while first appearance keeps the order and the record
    // keeps every frame.
    const files = new Map<string, BlockId>()
    for (const unit of settled) {
      if (unit.path !== undefined && unit.part !== undefined) files.set(unit.path, unit.part)
    }
    if (boundary.framing === "files") {
      return { status: "ok", parts, parents, framed: { kind: "files", files: Object.fromEntries(files) }, ...exit, ...carried, ...inserted }
    }
    // §11.10-11: a directory is one address, never N loose parts — the
    // manifest is the one file reference; non-file units (a stderr line,
    // a JSON note) stay as loose diagnostic parts, because evidence
    // never vanishes into an undelivered tree.
    const manifest = mintTree([...files.entries()].map(([path, block]) => ({ path, block })))
    const diagnostics = settled.flatMap((unit) =>
      unit.path === undefined && unit.part !== undefined ? [{ kind: "block", block: unit.part } as JsonValue] : [],
    )
    return {
      status: "ok",
      parts: [...diagnostics, { kind: "block", block: manifest.id }],
      parents: [...parents, manifest.id],
      framed: { kind: "tree", manifest },
      ...exit,
      ...carried,
      ...inserted,
    }
  }
  return {
    status: "fault",
    parts,
    parents,
    // §14.13/§14.10: the tool itself refused — the measure of what it
    // received rides the fault's detail, because the failed-result
    // shape is closed and the refusal is exactly where the sender must
    // read the cost of its root. A silent refusal states its silence,
    // the same fact shape the exit-data lane rides on ok. And the
    // INPUT ROAD is stated: a live client read argv for its input,
    // tested itself through bash argv, then refused its own tool call
    // with "missing tool in input" — and the model burned three passes
    // discovering what the machine always knew about its own delivery.
    fault: {
      code: "process_exit",
      detail: {
        code: verdict.exit.code,
        signal: verdict.exit.signal,
        input: `${stdin.bytes.byteLength} bytes on stdin — ${
          readPayloadDeclaration(deps.descriptor) !== undefined
            ? "the input document on the FIRST line, the declared payload's raw bytes after"
            : "one canonical JSON document"
        }, then EOF; argv and env carry no call input`,
        ...(parts.length === 0 ? { output: "the run emitted nothing before this exit — the status is its only word" } : {}),
        ...(verdict.exit.lingering === true ? { lingering: LINGER_NOTE } : {}),
        ...(exitReportsOperation(deps.descriptor)
          ? {
              operationReport:
                reported === undefined
                  ? "missing — emit exactly one { operation: { status: \"error\", code, message, detail? } } JSON line before a non-zero exit"
                  : "ambiguous — emit exactly one operation error report",
            }
          : {}),
        ...(stdin.closure === undefined ? {} : { payload: { closure: { ...stdin.closure } } }),
        ...(Object.keys(stdin.materialized).length === 0 ? {} : { materialized: { ...stdin.materialized } }),
      },
    },
  }
}

/** §11.11: the ordered loose parts and the full ordered parent list one
 * collected snapshot yields. */
const looseParts = (settled: readonly BoundedUnit[]): Collected => ({
  parts: settled.flatMap((unit) => (unit.part === undefined ? [] : [{ kind: "block", block: unit.part } as JsonValue])),
  parents: settled.flatMap((unit) => unit.parents),
})

type Verdict =
  | Readonly<{ kind: "terminal"; exit: BoundedExit }>
  | Readonly<{ kind: "budget" }>
  | Readonly<{ kind: "aborted" }>

const raceVerdict = async (
  terminal: Promise<BoundedExit>,
  budgetMs: number | undefined,
  signal: AbortSignal,
): Promise<Verdict> => {
  if (signal.aborted) return { kind: "aborted" }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race<Verdict>([
      terminal.then((exit) => ({ kind: "terminal", exit }) as const),
      ...(budgetMs === undefined
        ? []
        : [
            new Promise<Verdict>((resolve) => {
              timer = setTimeout(() => resolve({ kind: "budget" }), budgetMs)
            }),
          ]),
      new Promise<Verdict>((resolve) => {
        onAbort = () => resolve({ kind: "aborted" })
        signal.addEventListener("abort", onAbort, { once: true })
      }),
    ])
  } finally {
    clearTimeout(timer)
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort)
  }
}
