import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Content, Draft, ToolName } from "../tape/block.ts"
import { callsOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Registers } from "./registers.ts"
import type { Handles } from "./handles.ts"

/**
 * The step's tool definitions are its PERMISSIONS (D17, P§4.8): there is
 * no mode bit — the executor never reaches the ISA (E2), and the "mode" of
 * a step is the list of tools handed to it. compile renders only that
 * list, parse admits a call only from it; a call outside it is a trap,
 * never an execution. The shape faces the wire (name, description,
 * parameters — JSON schema), as the world's tools declare it. A tool's
 * definition lives WITH its handler — the processor's own words beside
 * their service in the loop, a world tool's beside its device.
 */
export type ToolDefinition = Readonly<{ name: ToolName; description: string; parameters: Json }>

/** The names of the processor's own words — the ISA's memory pair (LOAD,
 * STORE), the cursor (SET_BASE) and the closed call (CALL); their
 * definitions stand where they are served (loop.ts), and every reader of a
 * recorded call (compile, restore) names them from here. */
export const LOAD = "load"
export const STORE = "store"
export const SET_BASE = "set_base"
export const CALL = "call"

/**
 * THE HANDLER ABI — how a tool outside the processor answers a call. A
 * handler READS and RETURNS; the loop appends (W: the step is the one
 * writer of the chain). It is handed the read port, the registers, the
 * visible set (the handles the model may designate — an operand naming a
 * record resolves here and nowhere else), its trap frame — the operands,
 * the call record's address, the bundle slot it answers — and the run's
 * lifetime signal, so the operator's cut ends a running handler.
 */
export type HandlerContext = Readonly<{
  read: BlockReader
  registers: Registers
  handles: Handles
  args: Json
  call: Hash
  at?: number
  signal?: AbortSignal
}>

/** What a handler returns: the pair's content and the records it composed.
 * The appends stand BEFORE the pair (M3: the pair names them — a stored
 * value rides the content as a block part and the model reads it by
 * handle, never by a typed edge). */
export type HandlerOutcome = Readonly<{ content: Content; appends?: readonly Draft[] }>

export type Handler = (ctx: HandlerContext) => HandlerOutcome | Promise<HandlerOutcome>

/** THE PERMISSIONS OF A STEP (D17): the composition's whole list at the
 * top; under a frame, the names the call asked for (`call { system, tools
 * }`) — a subset of the caller's, checked when the call was served, so
 * narrowing is monotone along every chain of frames: no child ever holds
 * a word its caller lacked. A call that asked for no list inherits the
 * caller's. The operand is the frame record's own: the permission is
 * data of the log (Rep), never a register. */
export const permittedOf = (read: BlockReader, all: readonly ToolDefinition[], registers: Registers): readonly ToolDefinition[] => {
  if (registers.frame === undefined) return all
  const frame = read(registers.frame)
  const call = frame?.body.kind === "output" ? callsOf(frame.body.completion)[0] : undefined
  const asked = call === undefined ? undefined : argsOf(call.args)["tools"]
  if (!Array.isArray(asked)) return all
  const names = new Set(asked.filter((held): held is string => typeof held === "string"))
  return all.filter((tool) => names.has(tool.name))
}

/** THE WALK — the world's reader of a PATH under a visible root: the tree
 * convention (a record whose payload names its children) is the world's
 * grammar, never the processor's; the processor hands LOAD's `path` to
 * this reader and accepts the name it answers (the harness is Miller's
 * prover: it resolves and delivers, the step's read verifies). Nothing
 * answers a path that names no record. */
export type Walk = (read: BlockReader, root: Hash, path: string) => Hash | undefined

/** The table the loop dispatches through: tool name → handler. The model's
 * view of it is the definitions list; a name declared but not served is
 * `stuck` at dispatch, never a silent success. */
export type Handlers = Readonly<{ [tool: ToolName]: Handler }>

/** THE FAULT — ONE ENVELOPE, one composer: a flat json part
 * `{ fault: the name of the violated law, ...the fix at the point of
 * failure }`. Every refusal of every world tool speaks this envelope — a
 * second form of diagnosis is unrepresentable because a second composer
 * does not exist. */
export const faultOf = (fault: string, detail: Readonly<{ [key: string]: Json }> = {}): HandlerOutcome => ({
  content: [{ kind: "json", value: { fault, ...detail } }],
})

/** An error's words, whatever was thrown — for the `observed` of a fault. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The operands as a record — a tolerant reader: anything but a record is
 * no operands. */
export const argsOf = (args: Json): Readonly<{ [key: string]: Json }> => (isJsonRecord(args) ? args : {})

/** One string operand by key, or nothing. */
export const operandOf = (args: Json, key: string): string | undefined => {
  const held = argsOf(args)[key]
  return typeof held === "string" ? held : undefined
}
