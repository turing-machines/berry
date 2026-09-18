import type { Address } from "../../memory/address.ts"
import type { Memory } from "../../memory/memory.ts"
import { appendValue } from "../../processor/invocation.ts"
import { reference } from "../../processor/references.ts"
import type { SessionEnding } from "../media-sessions.ts"
import { clipTranscript } from "../transcript.ts"
import { BaseSession, type SessionWorld } from "./session.ts"
import type { EndingContext } from "./ending-context.ts"

/** A summary is a session the machine writes when a voice call or a recording ends with words in it: the seed's
 * summary program launched on the transcript, its words published on the chat line as Berry's own, never a session
 * the person addresses or a client lists. */
export class SummarySession extends BaseSession {
  readonly kind = "summary" as const
  readonly hidden = true

  /** Launch the summary of an ending: the transcript within its budget, where the unread part begins, and whatever
   * else the ending names (the session, the recording's clock). A session that ended with nothing said asks for none. */
  static async launch(world: SessionWorld, memory: Memory, target: Address, ending: SessionEnding): Promise<Address | undefined> {
    if (ending.transcript.length === 0) return undefined
    const clipped = clipTranscript(ending.transcript)
    const argument = appendValue(memory, {
      ...(ending.named ?? {}), source: reference(ending.source), link: ending.link, ...(ending.began === undefined ? {} : { began: ending.began }),
      transcript: [...clipped.transcript], ...(clipped.unread === undefined ? {} : { unread: clipped.unread }),
    })
    return world.launch(target, argument)
  }

  /** The source the summary was written of, as its argument names it. */
  source(): string | undefined {
    const held = this.argument()["source"]
    return typeof held === "string" ? held : undefined
  }

  /** The summary's words reach the chat line as the host's publication, once. */
  async onEnded(context: EndingContext): Promise<void> {
    const id = this.sessid.toString()
    if (context.published(id)) return
    const words = this.ending()?.words
    const source = this.source()
    const value = appendValue(this.memory, { id, kind: "summary", routine: this.program, at: context.now(), ...(source === undefined ? {} : { source }), ...(words === undefined ? { failed: true } : { text: words }) })
    const published = await context.publish(id, value)
    if (!published) return
    if (words === undefined) context.logger?.warn("summary.empty", { routine: this.program, session: id })
    else context.logger?.info("summary.delivered", { routine: this.program, session: id, characters: words.length })
  }
}
