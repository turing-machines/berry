import type { Content, FunctionResponse } from "@google/genai"
import type { GeminiLiveTransport } from "./live-transport.ts"

/** Gemini 3.1 accepts historical roles once, then realtime user updates and
 * native tool responses. History never doubles as a newly spoken utterance. */
export class GeminiLiveInput {
  readonly #wire: Pick<GeminiLiveTransport, "content" | "input" | "tools">
  #pending: Content[]

  constructor(wire: Pick<GeminiLiveTransport, "content" | "input" | "tools">, turns: Content[], activate = true) {
    this.#wire = wire
    const last = turns.at(-1)
    this.#pending = activate && last?.role === "user" ? [last] : []
    const history = this.#pending.length ? turns.slice(0, -1) : turns
    wire.content({ ...(history.length ? { turns: history } : {}), turnComplete: true })
  }

  get pending(): boolean { return this.#pending.length > 0 }

  write(turns: Content[], responses: FunctionResponse[]): void {
    const updates = [...this.#pending, ...turns]
    this.#pending = []
    const text: string[] = []
    for (const turn of updates) {
      if (turn.role !== "user") throw new Error("Gemini realtime updates require user content")
      for (const part of turn.parts ?? []) {
        if (part.text !== undefined) text.push(part.text)
        else if (part.inlineData) this.#wire.input({ video: part.inlineData })
        else if (part.functionResponse) text.push(JSON.stringify({ functionResponse: part.functionResponse }))
        else throw new Error("Unsupported Gemini realtime content")
      }
    }
    // A native tool receipt releases the synchronous function call before a
    // later machine message is submitted as a realtime update.
    if (responses.length) this.#wire.tools({ functionResponses: responses })
    if (text.length) this.#wire.input({ text: text.join("\n\n") })
  }
}
