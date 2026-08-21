import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Content, Draft } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Registers, RegisterWrite } from "./registers.ts"

/**
 * The trap handler's ABI (§4, §10.5): what the step hands a handler and
 * what a handler hands back. The model issues a service REQUEST; the
 * table holds the HANDLER that services it — the OS canon's trap handler,
 * a one-shot function, never a daemon. A handler is handed the READ
 * ports only — `read` (by address) and `scan` (the tape's order, grep's
 * road) — and returns content, drafts and register writes: the step
 * appends and applies (a trap does not write). Every handler in the
 * machine — the instructions, the world's tools, the monitor's services —
 * speaks this ABI, and composes its faults and reads its operands
 * through the helpers below.
 */

/** A tool's definition: the model-facing declaration the table projects —
 * the name, the diagnostic, the schema. Declared beside the Handler because
 * a tool IS the pair (definition, handler); dialects consume it, never define it. */
export type ToolDefinition = Readonly<{ name: string; description: string; parameters: unknown }>

export type HandlerContext = Readonly<{
  read: BlockReader
  /** The tape's own order (machine time) — the second read port: grep
   * walks it; most handlers never look. Read-only like `read`: a
   * handler still writes nothing. */
  scan: () => Iterable<Hash>
  registers: Registers
  /** The table's names as this context may call them (the mask applied) —
   * what a `callable` diagnostic lists, and what a service that composes a
   * child's mask narrows from (attach). A handler cannot see the table
   * itself; the step always hands the projection (optional only for a
   * hand-driven handler in a test). */
  callable?: readonly string[]
  args: Json
  /** The trap frame's return address: the trap output's own tape address —
   * already on the tape before the handler runs, exactly as a classical
   * SVC handler holds where it was entered. A monitor service saves
   * "where the caller stopped" from here; most handlers never look. */
  call: Hash
  /** The answered slot of a BUNDLE (absent = 0), the result's own `at`:
   * a service whose act needs a per-slot identity (attach — two spawns
   * in one bundle are two events) reads it; most handlers never look. */
  at?: number
  /** The turn's lifetime: the operator's interrupt reaches a RUNNING handler
   * through here (a live 120s run once held the machine mute and
   * uninterruptible while the operator shouted) — a long tool call races it
   * beside its own clocks; instant handlers never look. */
  signal?: AbortSignal
}>

export type HandlerOutcome = Readonly<{
  content: Content
  appends?: readonly Draft[]
  writes?: readonly RegisterWrite[]
}>

/** A handler may reach the world (§4: the privileged layer executes by
 * the table) — so it may be asynchronous; it still only READS the machine
 * and returns content, drafts and writes. */
export type Handler = (ctx: HandlerContext) => HandlerOutcome | Promise<HandlerOutcome>

/** The one fault envelope: `fault` names the violated law; the rest states
 * the fix at the point of failure — one flat shape everywhere;
 * monitor services write theirs through here too. */
export const faultOf = (fault: string, detail: { readonly [key: string]: Json }): HandlerOutcome => ({
  content: [{ kind: "json", value: { fault, ...detail } }],
})

/** A host error's own words for a diagnostic, stated once: the message
 * alone — never a stack, never a class name — the diagnostic bounds it. */
export const messageOf = (error: unknown): string => String(error instanceof Error ? error.message : error)

/** The tolerant read of a call's args, stated once: a json record
 * passes whole, anything else reads empty — each service's own checks
 * state from there. Monitor services read theirs through here too. */
export const argsOf = (args: Json): { readonly [key: string]: Json } => (isJsonRecord(args) ? args : {})

/** The tolerant read of a tool call's ONE string operand, stated once: a
 * bare string IS the operand, otherwise the named key of the record; an
 * empty notation is a missing one — the tool call's own refusal states. */
export const operandOf = (args: Json, key: string): string | undefined => {
  const held = typeof args === "string" ? args : argsOf(args)[key]
  return typeof held === "string" && held !== "" ? held : undefined
}
