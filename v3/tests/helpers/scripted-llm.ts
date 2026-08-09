import type { Llm, LlmConfig, LlmContext, LlmEvent } from "../../ports/llm.ts"

/**
 * Deterministic Llm double for scenario tests. Each turn optionally guards
 * on the composed context (`when`), so concurrent Heads consume their own
 * turns deterministically. Committed output is the fact; sampling
 * nondeterminism is outside these tests (§12).
 */
export type ScriptedEvents = readonly LlmEvent[] | ((context: LlmContext) => readonly LlmEvent[])

export type ScriptedTurn = Readonly<{
  when?: (context: LlmContext) => boolean
  events: ScriptedEvents
}>

export class ScriptedLlm implements Llm {
  private readonly turns: (ScriptedTurn | undefined)[]
  readonly seen: LlmContext[] = []

  constructor(turns: readonly ScriptedTurn[]) {
    this.turns = [...turns]
  }

  remaining(): number {
    return this.turns.filter((t) => t !== undefined).length
  }

  async *generate(_config: LlmConfig, context: LlmContext, _signal: AbortSignal): AsyncIterable<LlmEvent> {
    this.seen.push(context)
    for (let i = 0; i < this.turns.length; i++) {
      const turn = this.turns[i]
      if (turn === undefined) continue
      if (turn.when !== undefined && !turn.when(context)) continue
      this.turns[i] = undefined
      const events = typeof turn.events === "function" ? turn.events(context) : turn.events
      for (const event of events) yield event
      return
    }
    // No matching turn: an empty pass, which the machine commits nothing for.
  }
}

export const turn = (events: ScriptedEvents, when?: (context: LlmContext) => boolean): ScriptedTurn =>
  when === undefined ? { events } : { when, events }

export const say = (text: string): LlmEvent => ({ kind: "text", delta: text })

export const call = (tool: string, input: unknown): LlmEvent => ({
  kind: "tool_call",
  tool,
  input: input as never,
})

/** Matches a context whose system entries, window texts, call inputs or
 * rendered results contain the needle. */
export const contextHas = (needle: string) => (context: LlmContext): boolean => {
  if (context.system.some((s) => s.includes(needle))) return true
  return context.messages.some((m) => {
    switch (m.role) {
      case "system":
      case "user":
      case "assistant":
        return m.parts.some((p) => {
          switch (p.kind) {
            case "text":
              return p.text.includes(needle)
            case "json":
              return JSON.stringify(p.value).includes(needle)
            case "structured":
              return JSON.stringify(p.view).includes(needle)
            default:
              return false
          }
        })
      case "tool_call":
        return JSON.stringify(m.input).includes(needle)
      case "tool_result":
        return JSON.stringify(m.rendered).includes(needle)
    }
  })
}
