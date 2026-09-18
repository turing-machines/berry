import { BaseSession } from "./session.ts"

/** The chat is the conversation with the person: the root line, launched with the machine and never returning, on
 * the generation model. Every other session is launched from it or from a call, and every ending reaches it. */
export class ChatSession extends BaseSession {
  readonly kind = "chat" as const
  readonly hidden = false

  async onEnded(): Promise<void> { /* The chat does not end: a return of the root is the run's, not a session's ending. */ }
}
