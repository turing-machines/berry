import { appendValue } from "../../processor/invocation.ts"
import { reference } from "../../processor/references.ts"
import { sessionEnd, sessionMade } from "../../processor/session-view.ts"
import { SESSIONS_VIA } from "./via.ts"
import { BaseSession, InterruptRefused, titleOf, type InterruptCause } from "./session.ts"
import type { EndingContext } from "./ending-context.ts"

/** The machine's own words for a task that failed: that it failed, the head of the fault in plain words and never
 * the error value, and what stands of its work. They are what the line that tells the failure reads, the asking line
 * or the chat woken for it, and what a call hears; where no line is woken they stand on the feed and in a notice.
 * Phone tape 2026-09-20T00:22-00:25Z: a task's generation failed after 165 s, its ending was published as
 * `{"failed":true}` with no words, and the feed, the notices and the chat that had promised "the result will come in
 * a separate message" all stayed silent. The head is the fault's first sentence, whole: a cut at 120 characters ended
 * the words in "Please try again shor." (2026-09-20T01:45Z), and advice to try again is the telling line's to give. */
const failureWords = (reason: string, made: readonly string[]): string => {
  const line = reason.split("\n")[0]!.replace(/[{[].*$/, "").replace(/_/g, " ").trim()
  const sentence = line.split(/(?<=[.!?])\s+/)[0]!.replace(/[\s:;,.]+$/, "")
  const why = sentence.length <= 200 ? sentence : `${sentence.slice(0, 200).replace(/\s+\S*$/, "")}…`
  return `The task failed before it finished${why === "" ? "" : `: ${why}`}. ${made.length === 0 ? "Nothing was made." : `It had made: ${made.join(", ")}.`}`
}

/** A task is work a conversation asked for, running as a session of its own on the generation model; the model of
 * the line calls `task`, and the machine continues the request into a running task of the line or starts one. Its
 * ending reaches the conversation that asked, when it is not the chat and still open, and the chat line either way,
 * as one publication with a link to the task's line. A call hears it when the speaking classifier says the people paused.
 * It ends in exactly one of three ways, the record's one fact: returned, its words delivered; cancelled, reported to
 * nobody; failed, told in the machine's own words by the line that asked, the chat woken for it where no other line is. */
export class TaskSession extends BaseSession {
  readonly kind = "task" as const
  readonly hidden = false

  /** What the task was asked, cut to a title: the person's own words where the launch binds them, never the asking
   * line's elaboration of them, which stays the task's argument. */
  title(): string { return titleOf(this.memory, this.sessid) ?? this.program }

  /** A task interrupted ends cancelled, at once and with no result: by the person's Stop or by a line on their word. */
  override interrupt(cause?: InterruptCause): Promise<boolean> {
    if (this.status() === "terminal") return Promise.reject(new InterruptRefused("the task has ended already"))
    return this.world().interrupt(this.sessid, cause)
  }

  async onEnded(context: EndingContext): Promise<void> {
    const id = this.sessid.toString()
    if (context.published(id)) return
    const requester = this.launcher()
    // How it ended is one fact of the record, read by the view's own reader from this line's head: the list of
    // views is bounded, and an ending is delivered for every session.
    const head = this.head(), end = head === undefined ? undefined : sessionEnd(this.memory, head)
    const cancelled = end !== undefined && "cancelled" in end ? end : undefined, failed = end !== undefined && "failed" in end ? end : undefined
    if (cancelled !== undefined) {
      // A cancelled task reports nothing: no words on the chat's feed, nothing held for a call. The chat line keeps
      // the fact as the machine's data and wakes nobody, so the model never offers to go on with what the person
      // stopped; a call that asked for the task learns the same way, unless the call itself interrupted it.
      const note = appendValue(this.memory, { id, kind: "task", routine: this.program, at: context.now(), link: `session:${reference(this.sessid)}`, title: this.title(),
        cancelled: true, by: cancelled.by, ...(cancelled.reason === undefined ? {} : { reason: cancelled.reason }) })
      const told = requester !== undefined && !requester.equals(context.chat) && context.open(requester) && cancelled.by !== reference(requester)
      await context.publish(id, note, told ? { to: requester, content: [{ kind: "data" as const, address: note, mediaType: "application/json" }],
        options: { source: "machine" as const, origin: { via: SESSIONS_VIA, from: reference(this.sessid) }, wake: false } } : undefined)
      context.logger?.info("task.cancelled", { routine: this.program, session: id, kind: this.kind, title: this.title(), by: cancelled.by, ...(cancelled.reason === undefined ? {} : { reason: cancelled.reason.slice(0, 200) }),
        receivers: [{ line: context.chat.toString(), kind: "chat", how: "publication_no_wake" }, ...(requester === undefined || requester.equals(context.chat) ? [] : [{ line: requester.toString(), kind: context.kindOf(requester), how: told ? "input_no_wake" : !context.open(requester) ? "not_told_line_closed" : "not_told_it_interrupted" }])] })
      return
    }
    // A return that stands here passed the completion check at the model's door or was admitted by its bound, the
    // task closed only then (phone 2026-09-20: an ending held back here went on in a second session, and the person
    // saw the task's chip end and an identical one appear). What the last check could not confirm stands beside the
    // return in the record, so this life or the next says it.
    const { words, unconfirmed } = this.ending() ?? {}
    // A failed ending carries the machine's own words as its text, with the fault's head and what stands of the work
    // beside them as data: the line that tells the failure reads them, and the feed shows them only where the
    // publication wakes nobody (server/conversation.ts, `delivered`).
    const made = failed === undefined || head === undefined ? [] : sessionMade(this.memory, head)
    const said = failed === undefined ? words : failureWords(failed.reason, made)
    const heard = requester !== undefined && !requester.equals(context.chat) && context.open(requester)
    const link = `session:${reference(this.sessid)}`
    const value = appendValue(this.memory, { id, kind: "task", routine: this.program, at: context.now(), link, title: this.title(),
      ...(requester === undefined ? {} : { requester: reference(requester) }), ...(said === undefined ? {} : { text: said }),
      ...(failed === undefined ? {} : { failed: true, reason: failed.reason, ...(made.length === 0 ? {} : { made: [...made] }) }),
      // What the check could not confirm rides with the ending, so the line that asked can say so.
      ...(unconfirmed === undefined ? {} : { unconfirmed: [...unconfirmed] }) })
    // Both lines hear the same machine value, as data: a value binds the references its words spell, the task's
    // session and the pages it made, so the line that asked can name them; words as text bind nothing. A call hears
    // its words when the speaking classifier says the people paused: the speaking owner holds them and delivers at a pause in the people's talk.
    const delivery = { to: requester!, content: [{ kind: "data" as const, address: value, mediaType: "application/json" }], options: { source: "machine" as const, origin: { via: SESSIONS_VIA, from: reference(this.sessid) } } }
    const floored = heard && context.speaking !== undefined && context.kindOf(requester!) === "voice"
    // A failure is told by the line that promised the result: the asking line takes it as it takes any ending, and
    // where the chat asked, or the line that asked is gone, the publication itself wakes the chat, which a result
    // never does, its words being Berry's own on the feed already.
    const wakes = failed !== undefined && !heard
    const published = await context.publish(id, value, heard && !floored ? delivery : undefined, wakes ? true : undefined)
    if (!published) return
    const held = floored && context.speaking!.hold({ id, to: requester!, from: this.sessid, value, words: said ?? "The task ended without a result.", kind: "task" })
    if (floored && !held) await this.world().acceptTo(requester!, delivery.content, delivery.options)
    // The ending's road to each receiver, in one line: the chat reads the publication either way; the line that asked
    // takes it as input, a call has it held for the speaking classifier, a closed line hears nothing.
    const how = requester === undefined || requester.equals(context.chat) ? undefined : !heard ? "not_told_line_closed" : held ? "held_for_speaking" : floored ? "input_hold_refused" : "input"
    context.logger?.info("task.delivered", { routine: this.program, session: id, kind: this.kind, title: this.title(), ...(requester === undefined ? {} : { requester: requester.toString(), heard, ...(held ? { held: true } : {}) }),
      receivers: [{ line: context.chat.toString(), kind: "chat", how: wakes ? "publication_wake" : "publication" }, ...(how === undefined ? [] : [{ line: requester!.toString(), kind: context.kindOf(requester!), how }])],
      ...(failed === undefined ? {} : { failed: true, reason: failed.reason }), ...(said === undefined ? {} : { characters: said.length, words: said.slice(0, 200) }), ...(unconfirmed === undefined ? {} : { unconfirmed: unconfirmed.length }) })
  }
}
