import { appendValue } from "../../processor/invocation.ts"
import { reference } from "../../processor/references.ts"
import { SESSIONS_VIA } from "./via.ts"
import { BaseSession } from "./session.ts"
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

  async onEnded(context: EndingContext): Promise<void> {
    const id = this.sessid.toString()
    if (context.published(id)) return
    const words = this.ending()?.words
    const requester = this.launcher()
    const heard = requester !== undefined && !requester.equals(context.chat) && context.open(requester)
    const link = `session:${reference(this.sessid)}`
    const value = appendValue(this.memory, { id, kind: "task", routine: this.program, at: context.now(), link, title: this.title(),
      ...(requester === undefined ? {} : { requester: reference(requester) }), ...(words === undefined ? { failed: true } : { text: words }) })
    // Both lines hear the same machine value, as data: a value binds the references its words spell, the task's
    // session and the pages it made, so the line that asked can name them; words as text bind nothing. A call hears
    // its words when the speaking classifier says the people paused: the speaking owner holds them and delivers at a pause in the people's talk.
    const delivery = { to: requester!, content: [{ kind: "data" as const, address: value, mediaType: "application/json" }], options: { source: "machine" as const, origin: { via: SESSIONS_VIA, from: reference(this.sessid) } } }
    const floored = heard && context.speaking !== undefined && context.kindOf(requester!) === "voice"
    const published = await context.publish(id, value, heard && !floored ? delivery : undefined)
    if (!published) return
    const held = floored && context.speaking!.hold({ id, to: requester!, from: this.sessid, value, words: words ?? "The task ended without a result.", kind: "task" })
    if (floored && !held) await this.world().acceptTo(requester!, delivery.content, delivery.options)
    context.logger?.info("task.delivered", { routine: this.program, session: id, ...(requester === undefined ? {} : { requester: requester.toString(), heard, ...(held ? { held: true } : {}) }), ...(words === undefined ? { failed: true } : { characters: words.length }) })
  }
}
