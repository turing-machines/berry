import type { Address } from "../../memory/address.ts"
import { reference } from "../../processor/references.ts"
import { lineTranscript } from "../transcript.ts"
import { BaseSession, InterruptRefused } from "./session.ts"
import type { EndingContext } from "./ending-context.ts"

/** A voice call is a session on the live model, held open by the person until they hang up; its ending is the
 * recorded conversation, and what it leaves is its summary: launched on its transcript when words were said in it,
 * the summary's words reaching the chat line. The call itself is listed as a call, never as work. */
export class VoiceCallSession extends BaseSession {
  readonly kind = "voice" as const
  readonly hidden = false
  /** The person holds a call open and its media session's closing ends it, so its wait for words has no clock: a call
   * that only listened for 300 s was ended by the machine, a task's ending unspoken (phone 2026-09-19T22:10:36Z). */
  override readonly held = true

  /** A call ends only when the person hangs up: no line's word and no Stop cuts it. */
  override interrupt(): Promise<boolean> { return Promise.reject(new InterruptRefused("a call ends when the person hangs up and is never interrupted")) }

  /** The call's line as transcript lines, the person's words and Berry's spoken replies. */
  transcript(head: Address): string[] {
    try { return lineTranscript(this.memory, head) } catch { return [] }
  }

  async onEnded(context: EndingContext): Promise<void> {
    if (context.summarized(this.sessid)) return
    const head = this.head()
    if (head === undefined) return
    const transcript = this.transcript(head)
    if (transcript.length === 0) return
    await context.summarize("voice", { source: this.sessid, link: `session:${reference(this.sessid)}`, transcript, named: { session: reference(this.sessid) } })
  }
}
