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
 * objects. A data block on the tape references a blob by hash; the tape file
 * itself stays a log of events. Bytes travel as base64.
 */
export interface BlobStore {
  save(data: string): { blob: string; size: number }
  load(blob: string): string | undefined
}

/**
 * The ref table persisted beside the tape — like .git/refs. Refs are the
 * machine's only mutable state: durable names, and the heads of named
 * branches, so a restart resumes exactly where main stood — not at a leaf
 * heuristic that a crash mid-call would poison.
 */
export interface RefStore {
  load(): Record<string, Hash>
  save(refs: Record<string, Hash>): void
}

/** Read access to the tape — what the pure folds and views consume. */
export interface TapeReader {
  readonly blocks: readonly Block[]
  get(hash: Hash): Block | undefined
  /** Walk the first-parent chain from a block, newest first. */
  chain(from?: Hash): Iterable<Block>
}

// ── the processor interface ──────────────────────────────────────────────────
// The waist between the machine and any language model provider. The kernel
// speaks these neutral shapes; the driver renders them into the provider's
// wire format ("the tools array of an LLM API call is a rendered descriptor
// table") and parses the response back.

export type ParamDecl = {
  description: string
  kind?: 'string' | 'number' | 'object'
  enum?: readonly string[]
  optional?: boolean
}

export type ToolDecl = {
  name: string
  description: string
  params: Record<string, ParamDecl>
}

/** A tool invocation as the processor emitted it; args is the raw payload. */
export type Call = { id: string; tool: string; args: string }

export type TranscriptItem =
  | { kind: 'user'; text: string }
  | { kind: 'agent'; text: string }
  | { kind: 'call'; id: string; tool: string; args: string }
  | { kind: 'result'; id: string; tool: string; output: string }
  /**
   * A data block in the window: the text head always; media and the blob
   * address when known. The kernel fills `bytes` (base64, memory only) for
   * the modalities the model declares — the step carries the pixels, the
   * tape only ever carries the address.
   */
  | { kind: 'data'; text: string; media?: string; blob?: string; bytes?: string }

export type StepInput = {
  system: string
  tools: ToolDecl[]
  transcript: TranscriptItem[]
}

export type StepOutput = { text: string; calls: Call[] }

/** Everything that acts (§2): one step — context in, text and calls out. */
export interface Model {
  /** Display / provenance name, e.g. the model id. */
  readonly id: string
  /** Sampling parameters the driver applies — recorded on the tape as provenance. */
  readonly config?: Record<string, unknown>
  /** Media-type prefixes the model natively accepts ("image/", "audio/"); absent = text only. */
  readonly modalities?: string[]
  complete(input: StepInput): Promise<StepOutput>
}

/** The peripheral classical computer: runs a code body, returns its output. */
export interface Peripheral {
  run(tool: string, body: string, args: Record<string, unknown>): Promise<string>
  /**
   * DMA in: a peripheral file's bytes as base64, with the media type the
   * file's name implies (the adapter's knowledge — it owns the filesystem).
   * Throws if missing or oversized.
   */
  load(path: string): Promise<{ data: string; size: number; media?: string }>
  /** DMA out: write base64 bytes to a peripheral file. Returns bytes written. */
  store(path: string, data: string): Promise<number>
}

/**
 * Replace secret values before foreign text reaches the tape. The tape is
 * append-only and eternal; redaction happens at the boundary or not at all.
 * The core applies it to every path where outside text becomes a block —
 * peripheral output, decoded data blocks; ports apply it to user input.
 */
export type Redactor = (text: string) => string

/** Observability. Everything optional; the core works silently without it. */
export interface Trace {
  step?(index: number, input: StepInput): void
  call?(depth: number, tool: string, args: Record<string, unknown>): void
  result?(depth: number, output: string): void
}
