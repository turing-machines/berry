import type { Address } from "../history/address.ts"
import type { Block } from "../history/block.ts"
import type { Amounts } from "./budget.ts"
import type { CallId } from "./call-id.ts"
import type { Deadline } from "./deadline.ts"
import type { Outcome } from "./outcome.ts"

/** What a session has received since its previous step. */
export type Arrival =
  | Readonly<{ kind: "message"; event: Address; content: Address; source: string }>
  | Readonly<{ kind: "result"; event: Address; call: CallId; outcome: Outcome }>

export type StepInput = Readonly<{
  session: Address
  /** The call this session answers; a root answers none, so its answers are never returned. */
  parent: CallId | undefined
  argument: Address
  state: Address | undefined
  /** The session's latest step: the step part of the ids of the calls it made. */
  last: Address | undefined
  inbox: readonly Arrival[]
  open: readonly CallId[]
  /** Reads immutable blocks, so a step stays a function of what it is given. */
  read: (address: Address) => Block | undefined
}>

/** A call to a target, or a message to a session. `timeout` is relative, so a step stays deterministic; the runner
 * records the absolute deadline it admits. A started call's result is at once the child session's origin, and the
 * child's ending reaches the caller later as a message. */
export type Outgoing =
  | Readonly<{ call: Address; argument: Address; timeout?: number; start?: boolean }>
  | Readonly<{ message: Address; content: Address }>

export type StepOutput = Readonly<{
  state?: Address
  /** New blocks, each after the blocks its edges name. Every address the output names stands here or in the history. */
  blocks?: readonly Block[]
  outgoing?: readonly Outgoing[]
  /** The session's final answer. It ends the session, so a returning step makes no calls. */
  return?: Address
}>

/** Decides the next step of one session: code, a routine on the model its frontmatter selects, or an assembly
 * controller. The runner asks `ready` whenever something has arrived and runs `step` when it says yes. A step
 * returns a decision, never an act: the new state, the calls and messages to send, and the return that ends the
 * session. Both are deterministic, so any step can be derived again from the history. */
export interface Policy {
  ready(input: StepInput): boolean
  step(input: StepInput): StepOutput
}

/** A call as its handler receives it (OpenAI "function call", MCP `tools/call`). */
export type Call = Readonly<{
  /** The call's identity; its text is the idempotency key, the same on every retry. */
  id: CallId
  target: Address
  argument: Address
  deadline: Deadline | undefined
  signal: AbortSignal
  read: (address: Address) => Block | undefined
}>

/** What a handler answers (OpenAI "function call output"): a status, a value, the blocks it produced and the usage
 * it reports. */
export type CallOutput = Readonly<{
  status: "completed" | "failed" | "unknown"
  value?: Address
  blocks?: readonly Block[]
  usage?: Amounts
}>

/** Answers a call: a model, a tool, an outgoing channel. Anthropic and OpenAI name the code that answers a tool
 * call its handler. Its effects are declared by the machine's own side under the names MCP gives its tool
 * annotations, and here they are facts, never a foreign server's hints. */
export interface Handler {
  /** It does not modify its environment, so it may always be performed again. */
  readonly readOnly: boolean
  /** It may perform destructive updates; meaningful only when it is not read-only. */
  readonly destructive: boolean
  /** Calling it again with the same argument has no additional effect, so it may be performed again after a crash. */
  readonly idempotent: boolean
  handle(call: Call): Promise<CallOutput>
}

/** What a call target resolves to: a handler that answers it, or a policy whose child session answers it with
 * the part of the caller's permissions it wants. `admit` checks an argument against the callee's tool definition; the runner
 * hands it the argument's block and never reads it itself. */
export type Callee = Readonly<{ admit?: (argument: Block) => string | undefined }> & (
  | Readonly<{ handler: Handler }>
  | Readonly<{ policy: Policy; wants: readonly Address[] }>
)

export interface Components {
  resolve(target: Address): Callee | undefined
}

/** Time, composed explicitly. `after` runs `wake` no earlier than `ms` from now and returns its cancellation. */
export interface Clock {
  now(): number
  after(ms: number, wake: () => void): () => void
}
