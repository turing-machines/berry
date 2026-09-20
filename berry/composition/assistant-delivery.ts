import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Logger } from "../utils/log.ts"
import type { InputOptions } from "../processor/record.ts"
import type { InputContent } from "../processor/processor.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { sessionEnd, sessionMade } from "../processor/session-view.ts"
import type { SpeakingHold } from "../world/speaking.ts"
import type { SessionKind } from "../world/session.ts"
import { type IndependentExecution, type ExecutionWorld, argumentOf, titleOf } from "./execution.ts"

/** Assistant feed protocol, not an execution kind or a Processor operation. */
export const SESSIONS_VIA = "host:sessions"

export type DeliveryContext = Readonly<{
  /** The chat's own line, the root. */
  chat: Address
  /** Whether a publication by this id already stands on the chat line: the record's memory, so nothing is delivered twice. */
  published(id: string): boolean
  /** Publish a machine value on the chat line under the sessions' via, with an optional input effect on another line; false when it already stood.
   * `wake` makes the publication itself wake the chat: an ending the chat must tell the person of, where every other is evidence that wakes nothing. */
  publish(id: string, value: Address, effect?: Readonly<{ to: Address; content: InputContent; options: InputOptions }>, wake?: true): Promise<boolean>
  /** Whether a computation stands open now. */
  open(identity: Address): boolean
  /** The kind of the session a computation is, by its routine. */
  kindOf(identity: Address): SessionKind | undefined
  isCall(identity: Address): boolean
  speaking: SpeakingHold | undefined
  now(): string
  logger: Logger | undefined
}>

const failureWords = (reason: string, made: readonly string[]): string => {
  const line = reason.split("\n")[0]!.replace(/[{[].*$/, "").replace(/_/g, " ").trim()
  const sentence = line.split(/(?<=[.!?])\s+/)[0]!.replace(/[\s:;,.]+$/, "")
  const why = sentence.length <= 200 ? sentence : `${sentence.slice(0, 200).replace(/\s+\S*$/, "")}…`
  return `The task failed before it finished${why === "" ? "" : `: ${why}`}. ${made.length === 0 ? "Nothing was made." : `It had made: ${made.join(", ")}.`}`
}


/** Deliver the assistant's delegated work. Ordinary routine returns never enter this application policy. */
export const deliverTask = async (memory: Memory, world: ExecutionWorld, execution: IndependentExecution, context: DeliveryContext): Promise<void> => {
  const title = titleOf(memory, execution.sessid) ?? execution.routine
  const id = execution.sessid.toString()
  if (context.published(id)) return
  const requester = execution.launcher()
  // How it ended is one fact of the record, read by the view's own reader from this line's head: the list of
  // views is bounded, and an ending is delivered for every session.
  const head = execution.head(), end = head === undefined ? undefined : sessionEnd(memory, head)
  const cancelled = end !== undefined && "cancelled" in end ? end : undefined, failed = end !== undefined && "failed" in end ? end : undefined
  if (cancelled !== undefined) {
    // A cancelled task reports nothing: no words on the chat's feed, nothing held for a call. The chat line keeps
    // the fact as the machine's data and wakes nobody, so the model never offers to go on with what the person
    // stopped; a call that asked for the task learns the same way, unless the call itself interrupted it.
    const note = appendValue(memory, { id, kind: "task", routine: execution.routine, at: context.now(), link: `session:${reference(execution.sessid)}`, title: title,
      cancelled: true, by: cancelled.by, ...(cancelled.reason === undefined ? {} : { reason: cancelled.reason }) })
    const told = requester !== undefined && !requester.equals(context.chat) && context.open(requester) && cancelled.by !== reference(requester)
    await context.publish(id, note, told ? { to: requester, content: [{ kind: "data" as const, address: note, mediaType: "application/json" }],
      options: { source: "machine" as const, origin: { via: SESSIONS_VIA, from: reference(execution.sessid) }, wake: false } } : undefined)
    context.logger?.info("task.cancelled", { routine: execution.routine, session: id, kind: "task", title: title, by: cancelled.by, ...(cancelled.reason === undefined ? {} : { reason: cancelled.reason.slice(0, 200) }),
      receivers: [{ line: context.chat.toString(), kind: "chat", how: "publication_no_wake" }, ...(requester === undefined || requester.equals(context.chat) ? [] : [{ line: requester.toString(), kind: context.kindOf(requester), how: told ? "input_no_wake" : !context.open(requester) ? "not_told_line_closed" : "not_told_it_interrupted" }])] })
    return
  }
  const { words, unconfirmed } = execution.ending() ?? {}
  // A failed ending carries the machine's own words as its text, with the fault's head and what stands of the work
  // beside them as data: the line that tells the failure reads them, and the feed shows them only where the
  // publication wakes nobody (server/conversation.ts, `delivered`).
  const made = failed === undefined || head === undefined ? [] : sessionMade(memory, head)
  const said = failed === undefined ? words : failureWords(failed.reason, made)
  const heard = requester !== undefined && !requester.equals(context.chat) && context.open(requester)
  const link = `session:${reference(execution.sessid)}`
  const value = appendValue(memory, { id, kind: "task", routine: execution.routine, at: context.now(), link, title: title,
    ...(requester === undefined ? {} : { requester: reference(requester) }), ...(said === undefined ? {} : { text: said }),
    ...(failed === undefined ? {} : { failed: true, reason: failed.reason, ...(made.length === 0 ? {} : { made: [...made] }) }),
    // What the check could not confirm rides with the ending, so the line that asked can say so.
    ...(unconfirmed === undefined ? {} : { unconfirmed: [...unconfirmed] }) })
  // Both lines hear the same machine value, as data: a value binds the references its words spell, the task's
  // session and the pages it made, so the line that asked can name them; words as text bind nothing. A call hears
  // its words when the speaking classifier says the people paused: the speaking owner holds them and delivers at a pause in the people's talk.
  const delivery = { to: requester!, content: [{ kind: "data" as const, address: value, mediaType: "application/json" }], options: { source: "machine" as const, origin: { via: SESSIONS_VIA, from: reference(execution.sessid) } } }
  const floored = heard && context.speaking !== undefined && context.isCall(requester!)
  // A failure is told by the line that promised the result: the asking line takes it as it takes any ending, and
  // where the chat asked, or the line that asked is gone, the publication itself wakes the chat, which a result
  // never does, its words being Berry's own on the feed already.
  const wakes = failed !== undefined && !heard
  const published = await context.publish(id, value, heard && !floored ? delivery : undefined, wakes ? true : undefined)
  if (!published) return
  const held = floored && context.speaking!.hold({ id, to: requester!, from: execution.sessid, value, words: said ?? "The task ended without a result.", kind: "task" })
  if (floored && !held) await world.acceptTo(requester!, delivery.content, delivery.options)
  // The ending's road to each receiver, in one line: the chat reads the publication either way; the line that asked
  // takes it as input, a call has it held for the speaking classifier, a closed line hears nothing.
  const how = requester === undefined || requester.equals(context.chat) ? undefined : !heard ? "not_told_line_closed" : held ? "held_for_speaking" : floored ? "input_hold_refused" : "input"
  context.logger?.info("task.delivered", { routine: execution.routine, session: id, kind: "task", title: title, ...(requester === undefined ? {} : { requester: requester.toString(), heard, ...(held ? { held: true } : {}) }),
    receivers: [{ line: context.chat.toString(), kind: "chat", how: wakes ? "publication_wake" : "publication" }, ...(how === undefined ? [] : [{ line: requester!.toString(), kind: context.kindOf(requester!), how }])],
    ...(failed === undefined ? {} : { failed: true, reason: failed.reason }), ...(said === undefined ? {} : { characters: said.length, words: said.slice(0, 200) }), ...(unconfirmed === undefined ? {} : { unconfirmed: unconfirmed.length }) })
}

/** Summaries are ordinary executions whose results the assistant publishes on its feed. */
export const deliverSummary = async (memory: Memory, execution: IndependentExecution, context: DeliveryContext): Promise<void> => {
  const id = execution.sessid.toString()
  if (context.published(id)) return
  const words = execution.ending()?.words
  const source = argumentOf(memory, execution.sessid)["source"]
  const value = appendValue(memory, { id, kind: "summary", routine: execution.routine, at: context.now(), ...(typeof source === "string" ? { source } : {}), ...(words === undefined ? { failed: true } : { text: words }) })
  if (!await context.publish(id, value)) return
  if (words === undefined) context.logger?.warn("summary.empty", { routine: execution.routine, session: id })
  else context.logger?.info("summary.delivered", { routine: execution.routine, session: id, characters: words.length })
}
