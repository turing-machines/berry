import type { Hash, Json } from "../tape/hash.ts"
import { isHash, isJsonRecord } from "../tape/hash.ts"
import type { Call, Content, Draft, ToolName } from "../tape/block.ts"
import { callsOf, contentOfBody, draftOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Registers } from "./registers.ts"
import type { Addresses } from "./address.ts"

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
 * STORE), the register write (SET: the executor's registers `base` and
 * `env`, by key) and the closed call (CALL) — LD / ST / MOV / CALL; their
 * definitions stand where they are served (loop.ts), and every reader of a
 * recorded call (compile, restore) names them from here. */
export const LOAD = "load"
export const STORE = "store"
export const SET = "set"
export const CALL = "call"
/** The registers the executor may write through SET, by key — the cursor and the environment; head, tag and frame are the machine's. */
export const SET_REGISTERS = ["base", "env"] as const

/**
 * THE HANDLER ABI — how a tool outside the processor answers a call. A
 * handler READS and RETURNS; the loop appends (W: the step is the one
 * writer of the chain). It is handed the read port, the registers, the
 * visible set (the addresses the model may designate — an operand naming a
 * record resolves here and nowhere else), its trap frame — the operands,
 * the call record's address, the bundle slot it answers — and the run's
 * lifetime signal, so the operator's cut ends a running handler.
 */
export type HandlerContext = Readonly<{
  read: BlockReader
  registers: Registers
  addresses: Addresses
  args: Json
  call: Hash
  at?: number
  signal?: AbortSignal
}>

/** What a handler returns: the pair's content and the records it composed.
 * The appends stand BEFORE the pair (M3: the pair names them — a stored
 * value rides the content as a block part and the model reads it by
 * address, never by a typed edge). */
export type HandlerOutcome = Readonly<{ content: Content; appends?: readonly Draft[] }>

export type Handler = (ctx: HandlerContext) => HandlerOutcome | Promise<HandlerOutcome>

/** THE DECLARATIONS — the device table in memory: every word a step may call,
 * as the model sees it (the processor's own instructions first, then the
 * world's tools), written ONCE as a record of the world when the machine is
 * composed and named by the boot block under the role `tools`. The step
 * reads its list off that record (toolsOf) — never off the composition — so
 * the window is a function of the log, replay needs no composition, and
 * D17's "the list is a node reachable from the tag" holds literally; the
 * handlers stay devices of the composition (a declared word nobody serves is
 * `stuck`). One composer, one reader. */
export const DECLARATIONS = "tools"

export const declarationsOf = (tools: readonly ToolDefinition[]): Draft =>
  draftOf({ kind: "data", content: [{ kind: "json", value: { [DECLARATIONS]: tools as unknown as Json } }] }, "world")

const isDefinition = (value: Json): value is ToolDefinition & Json =>
  isJsonRecord(value) && typeof value["name"] === "string" && typeof value["description"] === "string" && isJsonRecord(value["parameters"])

/** The list a computation was born holding: the tag block's roles name the declarations record; its json carries the
 * definitions. A tag that names none — the bare processor of a test, a genesis composed without the role — declares nothing
 * but what the step's caller hands in. */
export const toolsOf = (read: BlockReader, tag: Hash): readonly ToolDefinition[] => {
  const genesis = read(tag)
  const roles = genesis === undefined ? undefined : contentOfBody(genesis.body).find((part) => part.kind === "json")
  const named = roles?.kind === "json" && isJsonRecord(roles.value) ? roles.value[DECLARATIONS] : undefined
  const record = isHash(named) ? read(named) : undefined
  const held = record === undefined ? undefined : contentOfBody(record.body).find((part) => part.kind === "json")
  const list = held?.kind === "json" && isJsonRecord(held.value) ? held.value[DECLARATIONS] : undefined
  return Array.isArray(list) ? list.filter(isDefinition) : []
}

/** THE FRAME'S CALL — the one reader of the call record a frame names: the
 * closed call stands alone in its step, so the record's one call carries
 * every operand of the activation — `system` (the declaration, by address),
 * `input` (the argument), `tools` (the permissions). Compile, the loop and
 * the permissions read it here. */
export const frameCallOf = (read: BlockReader, frame: Hash): Call | undefined => {
  const block = read(frame)
  return block?.body.kind === "output" ? callsOf(block.body.completion)[0] : undefined
}

/** THE PERMISSIONS OF A STEP (D17): the declarations the tag names at the
 * top; under a frame, the names the call asked for (`call { system, tools
 * }`) — a subset of the caller's, checked when the call was served, so
 * narrowing is monotone along every chain of frames: no child ever holds
 * a word its caller lacked. A call that asked for no list inherits the
 * caller's. Both are data of the log (Rep) — the declarations record and
 * the call record's operand — never a register, never the composition. */
export const permittedOf = (read: BlockReader, registers: Registers): readonly ToolDefinition[] => {
  const all = toolsOf(read, registers.tag)
  if (registers.frame === undefined) return all
  const call = frameCallOf(read, registers.frame)
  const asked = call === undefined ? undefined : argsOf(call.args)["tools"]
  if (!Array.isArray(asked)) return all
  const names = new Set(asked.filter((held): held is string => typeof held === "string"))
  return all.filter((tool) => names.has(tool.name))
}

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

/** An error's words, whatever was thrown — for the `observed` of a fault;
 * a wrapped cause follows in parentheses (a fetch that "failed" names the
 * socket's own word: a reset, a refused connect, an unknown host). */
export const messageOf = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error)
  return error.cause === undefined ? error.message : `${error.message} (${messageOf(error.cause)})`
}

/** The operands as a record — a tolerant reader: anything but a record is
 * no operands. */
export const argsOf = (args: Json): Readonly<{ [key: string]: Json }> => (isJsonRecord(args) ? args : {})

/** One string operand by key, or nothing. */
export const operandOf = (args: Json, key: string): string | undefined => {
  const held = argsOf(args)[key]
  return typeof held === "string" ? held : undefined
}
