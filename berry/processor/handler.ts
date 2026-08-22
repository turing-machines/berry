import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Content, Draft } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Tape } from "../tape/tape.ts"
import type { Registers, RegisterWrite } from "./registers.ts"

/**
 * THE TRAP ABI (§8) — one, for the ISA and for every program of the upper
 * floors. A handler READS and RETURNS; the step applies. The trap never
 * writes: by types it is handed the read ports alone (`read` by address,
 * `scan` in tape order), the file it may propose writes to, the
 * projection of the table under the mask, and its trap frame — the call's
 * address and the bundle slot it answers; the turn's lifetime signal
 * reaches it so the operator's cut ends a running handler.
 */
export type HandlerContext = Readonly<{
  read: BlockReader
  scan: Tape["scan"]
  registers: Registers
  /** The table's projection under the mask: what may be called here. */
  callable?: readonly string[]
  /** The trap frame: the operands, the call's address, the bundle slot. */
  args: Json
  call: Hash
  at?: number
  /** The turn's lifetime — to the running handler. */
  signal?: AbortSignal
}>

/** What a handler returns: the pair's content, the records it composed
 * (committed BEHIND the pair, in the same commit — the pair is the trap's
 * answer and what the handler appends follows it: an input it appends
 * wakes the machine after the pair; a stored value is named by address
 * in the content, never by a typed edge), and the register writes it
 * proposes (applied AFTER the pair commits). */
export type HandlerOutcome = Readonly<{ content: Content; appends?: readonly Draft[]; writes?: readonly RegisterWrite[] }>

export type Handler = (ctx: HandlerContext) => HandlerOutcome | Promise<HandlerOutcome>

/** A tool's wire declaration — what the model is told; it lives WITH its
 * handler, never on the partition. */
export type ToolDefinition = Readonly<{ name: string; description: string; parameters: Json }>

/** THE FAULT — ONE ENVELOPE, one composer: a flat json part
 * `{ fault: the name of the violated law, ...the fix at the point of
 * failure }`. Every refusal of every word and every program of the upper
 * floors speaks this envelope — a second form of diagnosis is
 * unrepresentable because a second composer does not exist. */
export const faultOf = (fault: string, detail: Readonly<{ [key: string]: Json }> = {}): HandlerOutcome => ({
  content: [{ kind: "json", value: { fault, ...detail } }],
})

/** An error's words, whatever was thrown — for the `observed` of a fault. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The operands as a record — a tolerant reader: anything but a record is
 * no operands. */
export const argsOf = (args: Json): Readonly<{ [key: string]: Json }> => (isJsonRecord(args) ? args : {})

/** One string operand by key — and a BARE STRING is the operand itself
 * (`load "system"`, `grep "words"`): the model's shorthand, read once here. */
export const operandOf = (args: Json, key: string): string | undefined => {
  if (typeof args === "string") return args
  const held = argsOf(args)[key]
  return typeof held === "string" ? held : undefined
}
