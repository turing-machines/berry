import { appendValue } from "../../processor/invocation.ts"
import { reference } from "../../processor/references.ts"
import { SESSIONS_VIA } from "./via.ts"
import { BaseSession, InterruptRefused, type InterruptCause } from "./session.ts"
import type { EndingContext } from "./ending-context.ts"

/** A task is work a conversation asked for, running as a session of its own on the generation model; the model of
 * the line calls `task`, and the machine continues the request into a running task of the line or starts one. Its
 * ending reaches the conversation that asked, when it is not the chat and still open, and the chat line either way,
 * as one publication with a link to the task's line. A call hears it when the speaking classifier says the people paused. */
export class TaskSession extends BaseSession {
  readonly kind = "task" as const
  readonly hidden = false

  /** The request the task was asked, in the person's words, cut to a title. */
  title(): string {
    const request = this.argument()["request"]
    return typeof request === "string" && request.trim() !== "" ? request.trim().slice(0, 80) : this.program
  }

  /** A task interrupted ends cancelled, at once and with no result: by the person's Stop or by a line on their word. */
  override interrupt(cause?: InterruptCause): Promise<boolean> {
    if (this.status() === "terminal") return Promise.reject(new InterruptRefused("the task has ended already"))
    return this.world().interrupt(this.sessid, cause)
  }

  async onEnded(context: EndingContext): Promise<void> {
    const id = this.sessid.toString()
    if (context.published(id)) return
    // An ending the completion check held back is never delivered: the task went on in a continuation, whose ending
    // is the task's. Read before anything else, since a held ending stands unpublished at every head from then on.
    if (context.completion?.withheld(this.sessid) === true) return
    const requester = this.launcher()
    const cancelled = this.view()?.cancelled
    if (cancelled !== undefined) {
      // A cancelled task reports nothing: no words on the chat's feed, nothing held for a call. The chat line keeps
      // the fact as the machine's data and wakes nobody, so the model never offers to go on with what the person
      // stopped; a call that asked for the task learns the same way, unless the call itself interrupted it.
      const note = appendValue(this.memory, { id, kind: "task", routine: this.program, at: context.now(), link: `session:${reference(this.sessid)}`, title: this.title(),
        cancelled: true, by: cancelled.by, ...(cancelled.reason === undefined ? {} : { reason: cancelled.reason }) })
      const told = requester !== undefined && !requester.equals(context.chat) && context.open(requester) && cancelled.by !== reference(requester)
      await context.publish(id, note, told ? { to: requester, content: [{ kind: "data" as const, address: note, mediaType: "application/json" }],
        options: { source: "machine" as const, origin: { via: SESSIONS_VIA, from: reference(this.sessid) }, wake: false } } : undefined)
      context.logger?.info("task.cancelled", { routine: this.program, session: id, by: cancelled.by, ...(cancelled.reason === undefined ? {} : { reason: cancelled.reason }) })
      return
    }
    const words = this.ending()?.words
    // The completion check stands here, where a task's return becomes an ending and before anyone hears it: what the
    // return claims is read against what the record shows (phone 2026-09-19: "ready and published" with nothing
    // published; "I continue working" as a return, which ended the task). Refused, nothing is delivered and the task
    // goes on; no check, or one that fails, delivers as ever; a return without words claims nothing.
    const checked = words === undefined ? undefined : await context.completion?.check(this.sessid, words, context.now())
    if (checked?.refused === true) return
    const heard = requester !== undefined && !requester.equals(context.chat) && context.open(requester)
    const link = `session:${reference(this.sessid)}`
    const value = appendValue(this.memory, { id, kind: "task", routine: this.program, at: context.now(), link, title: this.title(),
      ...(requester === undefined ? {} : { requester: reference(requester) }), ...(words === undefined ? { failed: true } : { text: words }),
      // What the check could not confirm rides with the ending, so the line that asked can say so.
      ...(checked?.unconfirmed === undefined ? {} : { unconfirmed: [...checked.unconfirmed] }) })
    // Both lines hear the same machine value, as data: a value binds the references its words spell, the task's
    // session and the pages it made, so the line that asked can name them; words as text bind nothing. A call hears
    // its words when the speaking classifier says the people paused: the speaking owner holds them and delivers at a pause in the people's talk.
    const delivery = { to: requester!, content: [{ kind: "data" as const, address: value, mediaType: "application/json" }], options: { source: "machine" as const, origin: { via: SESSIONS_VIA, from: reference(this.sessid) } } }
    const floored = heard && context.speaking !== undefined && context.kindOf(requester!) === "voice"
    const published = await context.publish(id, value, heard && !floored ? delivery : undefined)
    if (!published) return
    const held = floored && context.speaking!.hold({ id, to: requester!, from: this.sessid, value, words: words ?? "The task ended without a result.", kind: "task" })
    if (floored && !held) await this.world().acceptTo(requester!, delivery.content, delivery.options)
    context.logger?.info("task.delivered", { routine: this.program, session: id, ...(requester === undefined ? {} : { requester: requester.toString(), heard, ...(held ? { held: true } : {}) }), ...(words === undefined ? { failed: true } : { characters: words.length }), ...(checked?.unconfirmed === undefined ? {} : { unconfirmed: checked.unconfirmed.length }) })
  }
}
