import type { Block, BlockBody, Hash } from './block.ts'

/**
 * The ports of the machine: everything the core needs from the world, as
 * interfaces. Adapters implement them; the core never touches a platform API.
 * Rust: each interface is a trait, each adapter an impl.
 */

/** Content addressing: body → hash. */
export type Address = (body: BlockBody) => Hash

/** Persistence of the tape. Load once at start, save every appended block. */
export interface BlockStore {
  load(): Block[]
  save(block: Block): void
}

/**
 * Content-addressed storage for raw bytes, beside the tape — like git
 * objects. A data block on the tape references a blob by hash; the tape
 * itself stays a log of events. Bytes travel as base64.
 */
export interface BlobStore {
  save(data: string): { blob: string; size: number }
  load(blob: string): string | undefined
}

/** The machine's registers: line heads, the lines' eyes, and the run table. */
export type Registers = {
  heads: Record<string, Hash>
  saw?: Record<string, Hash>
  runs?: Record<string, Hash>
}

/**
 * The register file persisted beside the tape — like .git/refs/heads plus
 * HEAD. The machine's ONLY mutable state: the heads of named lines (where
 * each line stands, so a restart resumes exactly where it stood — not at
 * a leaf heuristic a crash mid-call would poison), the eyes (`saw`) — per
 * line, the newest block its latest turn had in view, so a restart never
 * re-earns a turn over a line it already covered — and the run table
 * (`runs`): peripheral processes still owing their exit's delivery, each
 * name to its call site, cleared only once the delivery is ON the tape, so
 * a restart re-opens what a crash cut short. Nothing else is state: durable names are
 * tape content (ref blocks) replayed at load, and WHICH lines the machine
 * steps is derived from the tape at every look — a named head whose fold
 * yields a standing prefix. Derived, not stored.
 */
export interface RegisterStore {
  load(): Registers
  save(regs: Registers): void
}

/** Read access to the tape — what the pure folds and views consume. */
export interface TapeReader {
  readonly blocks: readonly Block[]
  /** Durable names, replayed from ref blocks — a cell may hold one as an address. */
  readonly names: ReadonlyMap<string, Hash>
  /** The heads of named lines — moved only by the line's own steps. */
  readonly heads: ReadonlyMap<string, Hash>
  get(hash: Hash): Block | undefined
  /** Walk the first-parent chain from a block, newest first. */
  trajectory(from?: Hash): Iterable<Block>
  /**
   * The text a block speaks: a string payload as written; a data block's
   * bytes decoded, when the blob store holds them and they are UTF-8.
   * A reader that could not follow a data block's reference would read
   * only half the tape.
   */
  text(at: Hash): string | undefined
}

// ── the processor interface ──────────────────────────────────────────────────
// The waist between the machine and any language model provider. The core
// speaks these neutral shapes; the driver renders them into the wire — a
// provider's tools array, an open model's <tools> text in the prompt — the
// way a chat template does, and parses the response back.

/**
 * A tool as declared to a step: the name, and the cell's value exactly as
 * its author wrote it. The core does not read the value — schemas are
 * content; whatever dialect a processor needs is the driver's rendering.
 */
export type ToolDecl = {
  name: string
  value: unknown
}

/** A tool invocation as the processor emitted it; args is the raw payload. */
export type Call = { id: string; tool: string; args: string }

/**
 * A message: one unit of the window, and `role` is the machine's own role
 * vocabulary — exactly the conversation-shaped block types of the tape:
 * user, assistant, call, result, data. One lexicon through every level;
 * the projection renames nothing. The machine's roles are wider than any
 * provider's dialect — the driver reduces call/result/data into its wire
 * the way a chat template does.
 *
 * data: the text head always; media and the blob address when known. The
 * core fills `bytes` (base64, memory only) for the modalities the model
 * declares — the step carries the pixels, the tape only the address.
 */
export type Message =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string }
  | { role: 'call'; id: string; tool: string; args: string }
  | { role: 'result'; id: string; tool: string; output: string }
  | { role: 'data'; text: string; media?: string; blob?: string; bytes?: string }

/**
 * The context of one step: the image (standing text + table) and the
 * window's messages — what a processor actually sees, assembled at the
 * step and thrown away. The driver renders it into its wire.
 */
export type Context = {
  system: string
  tools: ToolDecl[]
  messages: Message[]
}

export type StepOutput = { text: string; calls: Call[] }

/** Everything that acts (§2): one step — a context in, text and calls out. */
export interface Model {
  /** Display / provenance name, e.g. the model id. */
  readonly id: string
  /** Sampling parameters the driver applies — recorded on the tape as provenance. */
  readonly config?: Record<string, unknown>
  /** Media-type prefixes the model natively accepts ("image/", "audio/"); absent = text only. */
  readonly modalities?: string[]
  /** One step. An aborted signal cancels the attempt — never retried. */
  complete(context: Context, signal?: AbortSignal): Promise<StepOutput>
}

/**
 * The settle window, part of THIS contract: raw stream bytes settle into
 * a chunk once the process stays quiet this long (the same move a speech
 * adapter makes settling utterances — the tape records settled meaning,
 * never keystrokes), and the core's announce grace waits out exactly one
 * such window before first words deliver. Two constants once stated it
 * independently — a tuning of one side away from a grace that no longer
 * covers a one-shot's exit.
 */
export const SETTLE_MS = 300

/**
 * What an open process tells the machine: settled output, then its end.
 * The adapter settles raw stream bytes into chunks (quiet or a size cap);
 * the core lands each chunk as a block. `exit` fires exactly once, after
 * the final flush — code null means the process never ran or was killed,
 * and `cause` names why in either case.
 */
export type PipeIO = {
  chunk(text: string): void
  exit(e: { code: number | null; cause?: string }): void
}

/** The write end and the kill switch of an open process. */
export type Pipe = {
  /** Write text into the process's stdin. */
  write(text: string): void
  /** Kill the process; exit() still fires, once. */
  kill(): void
  /**
   * One line stating how this open delivered its args — the peripheral's
   * own dialect, spoken for the record: a died run's fault quotes it, so
   * a tool parsed for a different convention shows the mismatch at the
   * corpse instead of sending the model probing blind.
   */
  how?: string
  /**
   * The OS process id, when the peripheral runs a real process (the
   * outermost pid when sandbox-wrapped). Observation truth for the ack
   * and the liveness read: the peripheral materializes the script under
   * the RUN's name, so an OS-side look by the source filename finds
   * nothing — a model once ps-grepped its live daemon by the file it
   * wrote, read the empty answer as death, and launched a rogue second
   * instance (the 409 tape). sys_kill stays the lawful end.
   */
  pid?: number
}

/**
 * The peripheral classical computer. ONE way anything runs on it: open a
 * process — the pipe. A one-shot command and a daemon are the same open;
 * they differ only in when exit() fires. How args reach the process is
 * the peripheral's own dialect — the shell passes named args as
 * `--key value` argv pairs and exports them as environment variables
 * (the two vectors of one execve), a bare string or an array as
 * positionals; a device reads them directly. stdin, stdout and the end of
 * the process flow through the pipe. No timeout lives here: how long a
 * caller waits is the caller's budget, never the process's law.
 */
/**
 * Every shape a caller's args take, total: named (an object — the shell's
 * `--key value` pairs and environment), positional (an array or a bare
 * string), never silently empty.
 */
export type Args = Record<string, unknown> | unknown[] | string

export interface Peripheral {
  open(tool: string, text: string, args: Args, io: PipeIO): Pipe
  /**
   * DMA in: the bytes at a peripheral address, as base64, with whatever
   * the peripheral knows about them — the media type and display name its
   * own addressing implies. What an address names is the adapter's affair;
   * the core hands it over opaque. Throws if missing or oversized.
   */
  load(addr: string): Promise<{ data: string; size: number; media?: string; name?: string }>
  /** DMA out: write base64 bytes at a peripheral address. Returns bytes written. */
  store(addr: string, data: string): Promise<number>
}

/**
 * Deferred scheduling — the core's one relation to wall time: run `fn`
 * after `ms` and return the cancel, total before and after firing. The
 * core OWES time-shaped debts — the re-wake, the re-land, the
 * announcement's grace, the sync budget — but WHEN is the platform's
 * affair: behind this port the core stays free of platform APIs, and a
 * test or another runtime brings its own clock.
 */
export type Defer = (ms: number, fn: () => void) => () => void

/**
 * Replace secret values before foreign text reaches the tape. The tape is
 * append-only and eternal; redaction happens at the boundary or not at all.
 * The core applies it to every path where outside text becomes a block —
 * peripheral output, decoded data blocks; ports apply it to user input.
 */
export type Redactor = (text: string) => string

/**
 * The machine's environment: where a runtime secret's VALUE lives — beside
 * the tape, never on it. The sys_set("secret/<NAME>") gesture moves a value
 * in here before anything lands; the adapter behind this port is the same
 * source the redactor scrubs by and the peripheral delivers into every
 * call's and process's environment as $NAME. A machine wired without one
 * has no environment, and the gesture says so instead of losing the value.
 */
export interface SecretStore {
  set(name: string, value: string): void
  clear(name: string): void
}

/** Observability. Everything optional; the core works silently without it. */
export interface Trace {
  step?(index: number, context: Context): void
  call?(depth: number, tool: string, args: Record<string, unknown>): void
  result?(depth: number, output: string): void
}
