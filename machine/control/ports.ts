import type { Address } from "../history/address.ts"
import type { Block } from "../history/block.ts"
import type { Amounts } from "./budget.ts"
import type { CallId } from "./call-id.ts"
import type { Deadline } from "./deadline.ts"
import type { Outcome } from "./outcome.ts"

/** What a session has received since its previous turn. */
export type Arrival =
  | Readonly<{ kind: "message"; event: Address; content: Address; source: string }>
  | Readonly<{ kind: "result"; event: Address; call: CallId; outcome: Outcome }>

export type TurnInput = Readonly<{
  session: Address
  /** The call this session answers; a root answers none, so its answers are never returned. */
  parent: CallId | undefined
  argument: Address
  state: Address | undefined
  /** The session's latest turn: the turn part of the ids of the calls it made. */
  last: Address | undefined
  inbox: readonly Arrival[]
  open: readonly CallId[]
  /** Reads immutable blocks, so a turn stays a function of what it is given. */
  read: (address: Address) => Block | undefined
}>

/** A call to a target, or a message to a session. `timeout` is relative, so a turn stays deterministic; control
 * records the absolute deadline it admits. A started call's result is at once the child session's origin, and the
 * child's ending reaches the caller later as a message. */
export type Outgoing =
  | Readonly<{ call: Address; argument: Address; timeout?: number; start?: boolean }>
  | Readonly<{ message: Address; content: Address }>

export type TurnOutput = Readonly<{
  state?: Address
  /** New blocks, each after the blocks its edges name. Every address the output names stands here or in the history. */
  blocks?: readonly Block[]
  outgoing?: readonly Outgoing[]
  /** The session's final answer. It ends the session, so a returning turn makes no calls. */
  return?: Address
}>

/** Takes the turns of a session: a code handler, a routine with a model, or an assembly controller.
 * Both methods are deterministic; a model is never part of a turn, only a call a turn makes. */
export interface Owner {
  ready(input: TurnInput): boolean
  turn(input: TurnInput): TurnOutput
}

export type Invocation = Readonly<{
  /** The call's identity; its text is the idempotency key, the same on every retry. */
  call: CallId
  target: Address
  argument: Address
  deadline: Deadline | undefined
  signal: AbortSignal
  read: (address: Address) => Block | undefined
}>

export type Performed = Readonly<{
  status: "completed" | "failed" | "unknown"
  value?: Address
  blocks?: readonly Block[]
  usage?: Amounts
}>

/** Answers a call: a model of any class, a tool, an outgoing channel. */
export interface Executor {
  readonly delivery: "at-least-once" | "at-most-once"
  readonly effect: "read" | "reversible" | "irreversible"
  perform(invocation: Invocation): Promise<Performed>
}

/** What a call target resolves to: an executor that answers it, or an owner whose child session answers it with
 * the part of the caller's permissions it wants. `admit` checks an argument against the callee's tool definition; control
 * hands it the argument's block and never reads it itself. */
export type Callee = Readonly<{ admit?: (argument: Block) => string | undefined }> & (
  | Readonly<{ executor: Executor }>
  | Readonly<{ owner: Owner; wants: readonly Address[] }>
)

export interface Components {
  resolve(target: Address): Callee | undefined
}

/** Time, composed explicitly. `after` runs `wake` no earlier than `ms` from now and returns its cancellation. */
export interface Clock {
  now(): number
  after(ms: number, wake: () => void): () => void
}
