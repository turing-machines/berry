import { Address } from "../history/address.ts"
import { Block } from "../history/block.ts"
import { canonicalBytes, isJsonObject, parseCanonical, type Json } from "../history/canonical.ts"
import { amounts, amountsJson, Budget, type Amounts } from "./budget.ts"
import { CallId } from "./call-id.ts"
import { Deadline } from "./deadline.ts"
import { Permissions } from "./permissions.ts"
import { Outcome, type Status } from "./outcome.ts"

/** A session is born. A root has no parent call; a child answers the call that opened it. */
export type Origin = Readonly<{ kind: "origin"; policy: Address; argument: Address; permissions: Permissions; budget: Budget; deadline: Deadline | undefined; parent: CallId | undefined }>

/** Something arrived on a session's line. Runner stamps the source; content cannot claim one. */
export type Message = Readonly<{ kind: "message"; session: Address; previous: Address; content: Address; source: string }>

/** A call a step makes. Runner records the deadline it admitted, or none when it refused the call. */
export type CallEntry = Readonly<{ call: Address; argument: Address; deadline: Deadline | undefined; start: boolean }>
export type MessageEntry = Readonly<{ message: Address; content: Address }>
export type Entry = CallEntry | MessageEntry

/** The only change to a session: it consumes every arrival since the session's previous step. `open` names the
 * calls of earlier steps still open before it and `spent` the session's own spending after it, so a session is
 * derived from its latest step and the arrivals after it, never by walking its whole line. */
export type Step = Readonly<{ kind: "step"; session: Address; previous: Address; state: Address | undefined; outgoing: readonly Entry[]; return: Address | undefined; open: readonly CallId[]; spent: Amounts }>

/** The one result of a call, on the caller's line (OpenAI `function_call_output`, MCP `CallToolResult`, Anthropic
 * `tool_result`). A result for a call already settled is late: recorded, never delivered. */
export type Result = Readonly<{ kind: "result"; session: Address; previous: Address; call: CallId; outcome: Outcome; usage: Amounts; late: boolean }>

export type Event = Origin | Message | Step | Result

/** The source the runner stamps on a stop, and the prefix of the source a child's ending carries to its caller. */
export const STOP_SOURCE = "runner:stop"
export const SESSION_SOURCE = "session:"

export const isCallEntry = (entry: Entry): entry is CallEntry => "call" in entry

const text = (address: Address | undefined): Json => address?.toString() ?? null
const at = (deadline: Deadline | undefined): Json => deadline?.at ?? null

const shape = (event: Event): { data: Json; edges: Address[] } => {
  switch (event.kind) {
    case "origin":
      return {
        data: { origin: { policy: text(event.policy), argument: text(event.argument), permissions: event.permissions.toJson(), budget: event.budget.toJson(), deadline: at(event.deadline), parent: event.parent?.toString() ?? null } },
        edges: [event.policy, event.argument, ...event.permissions.allowed(), ...(event.parent === undefined ? [] : [event.parent.step])],
      }
    case "message":
      return {
        data: { message: { session: text(event.session), previous: text(event.previous), content: text(event.content), source: event.source } },
        edges: [event.session, event.previous, event.content],
      }
    case "step":
      return {
        data: {
          step: {
            session: text(event.session),
            previous: text(event.previous),
            state: text(event.state),
            outgoing: event.outgoing.map(entry => isCallEntry(entry)
              ? { call: text(entry.call), argument: text(entry.argument), deadline: at(entry.deadline), start: entry.start }
              : { message: text(entry.message), content: text(entry.content) }),
            return: text(event.return),
            open: event.open.map(String),
            spent: amountsJson(event.spent),
          },
        },
        edges: [
          event.session, event.previous,
          ...(event.state === undefined ? [] : [event.state]),
          ...(event.return === undefined ? [] : [event.return]),
          ...event.outgoing.flatMap(entry => isCallEntry(entry) ? [entry.call, entry.argument] : [entry.message, entry.content]),
          ...event.open.map(call => call.step),
        ],
      }
    case "result":
      return {
        data: { result: { session: text(event.session), previous: text(event.previous), call: event.call.toString(), status: event.outcome.status, value: text(event.outcome.value), usage: amountsJson(event.usage), late: event.late } },
        edges: [event.session, event.previous, event.call.step, ...(event.outcome.value === undefined ? [] : [event.outcome.value])],
      }
  }
}

export const eventBlock = (event: Event): Block => {
  const { data, edges } = shape(event)
  return new Block(canonicalBytes(data), edges)
}

type Body = { readonly [key: string]: Json }

const field = (body: Body, name: string): Json => {
  if (!(name in body)) throw new Error(`an event lacks ${name}`)
  return body[name]!
}
const address = (body: Body, name: string): Address => Address.parse(String(field(body, name)))
const maybeAddress = (body: Body, name: string): Address | undefined => field(body, name) === null ? undefined : address(body, name)
const maybeDeadline = (body: Body, name: string): Deadline | undefined => {
  const value = field(body, name)
  return value === null ? undefined : new Deadline(Number(value))
}
const object = (value: Json, what: string): Body => {
  if (!isJsonObject(value)) throw new Error(`${what} is not an object`)
  return value
}

const entry = (value: Json): Entry => {
  const body = object(value, "an outgoing entry")
  if ("call" in body) return { call: address(body, "call"), argument: address(body, "argument"), deadline: maybeDeadline(body, "deadline"), start: field(body, "start") === true }
  return { message: address(body, "message"), content: address(body, "content") }
}

/** Reads an event from its block, and only from the one canonical encoding of that event. */
export const decodeEvent = (block: Block): Event => {
  const value = object(parseCanonical(block.data()), "an event")
  const [kind, ...rest] = Object.keys(value)
  if (kind === undefined || rest.length > 0) throw new Error(`block ${block.address} is not an event`)
  const body = object(value[kind]!, `a ${kind} event`)
  const event = ((): Event => {
    switch (kind) {
      case "origin": {
        const parent = field(body, "parent")
        return { kind, policy: address(body, "policy"), argument: address(body, "argument"), permissions: Permissions.fromJson(field(body, "permissions")), budget: Budget.fromJson(field(body, "budget")), deadline: maybeDeadline(body, "deadline"), parent: parent === null ? undefined : CallId.parse(String(parent)) }
      }
      case "message":
        return { kind, session: address(body, "session"), previous: address(body, "previous"), content: address(body, "content"), source: String(field(body, "source")) }
      case "step": {
        const outgoing = field(body, "outgoing")
        const open = field(body, "open")
        if (!Array.isArray(outgoing) || !Array.isArray(open)) throw new Error("a step's outgoing entries and open calls are lists")
        return { kind, session: address(body, "session"), previous: address(body, "previous"), state: maybeAddress(body, "state"), outgoing: outgoing.map(entry), return: maybeAddress(body, "return"), open: open.map(call => CallId.parse(String(call))), spent: amounts(field(body, "spent"), "a step's spending") }
      }
      case "result":
        return { kind, session: address(body, "session"), previous: address(body, "previous"), call: CallId.parse(String(field(body, "call"))), outcome: new Outcome(String(field(body, "status")) as Status, maybeAddress(body, "value")), usage: amounts(field(body, "usage"), "a result's usage"), late: field(body, "late") === true }
      default:
        throw new Error(`block ${block.address} is not an event`)
    }
  })()
  if (!eventBlock(event).equals(block)) throw new Error(`block ${block.address} is not the canonical encoding of a ${kind} event`)
  return event
}

/** A reason the runner records in its own words: a refusal, a stop, a cut. It never interprets content. */
export const note = (reason: string): Block => new Block(canonicalBytes({ runner: reason }), [])
