import type { HeadName } from "../core/names.ts"
import type { LlmEvent } from "../ports/llm.ts"
import type { MachineEvent } from "./types.ts"

/**
 * WHAT A SURFACE IS TOLD WHILE A PASS RUNS.
 *
 * The pass itself only produces blocks; this decides what anyone watching
 * gets to see before those blocks exist. It hides one thing: the shape of
 * the observation channel — which phases are reported, how often, and with
 * what numbers beside them. Nothing here is durable, and nothing here
 * changes what settles.
 *
 * THE LAW: ALIVENESS IS A NUMBER THAT MOVES. A spinner alone reads the
 * same for a model deep in thought, a model writing a file into a call,
 * and a connection that died mid-stream. Live tapes paid for all three:
 * minutes of "thinking…" with nothing to judge it by, and a frozen
 * "generating…" while kilobytes of a game file went down the wire as call
 * arguments — text that never becomes text, on a channel that showed only
 * text. So volumes ride with the phase, on a HEARTBEAT: often enough that
 * a stopped number reads as stopped, rare enough that a long pass costs a
 * handful of events instead of one per token.
 *
 * Two more laws live here, both bought the same way:
 * - Reasoning moves the reported phase and NOTHING else. It is never
 *   durable, never a word on a screen; only its volume is reported.
 * - A loss the adapter reports about ITSELF becomes a fault the surface
 *   can show. Text that vanishes without a word leaves every layer above
 *   telling the user something the model never said.
 */
export type ObservationDeps = Readonly<{ emit: (event: MachineEvent) => void }>

/** How often a running pass reports its volume. */
const HEARTBEAT_MS = 1500

export class Observation {
  private readonly deps: ObservationDeps

  constructor(deps: ObservationDeps) {
    this.deps = deps
  }

  /**
   * Pass the model's events through, reporting on the way. Every event a
   * fold needs comes out unchanged; reasoning and drafting are
   * consumed here because none of them is content.
   */
  async *watch(head: HeadName, events: AsyncIterable<LlmEvent>): AsyncIterable<LlmEvent> {
    let phase: "generating" | "thinking" = "generating"
    let thought = 0
    let produced = 0
    let beat = 0

    /** A volume report, at most one per heartbeat. The phase transition
     * out of thinking always reports, because the first written word is
     * news whatever the clock says. */
    const report = (status: "generating" | "thinking", now: number, force: boolean): void => {
      if (!force && now - beat < HEARTBEAT_MS) return
      beat = now
      this.deps.emit({
        kind: "status",
        head,
        status,
        ...(status === "thinking" ? { thought } : { produced }),
      })
    }

    for await (const event of events) {
      const now = Date.now()
      if (event.kind === "text") {
        this.deps.emit({ kind: "text", head, delta: event.delta })
        produced += event.delta.length
        const starting = phase === "thinking"
        phase = "generating"
        report("generating", now, starting)
        yield event
        continue
      }
      if (event.kind === "drafting") {
        // A call's arguments are bytes that will never be words: a model
        // writing a file into a call must not look like a hung connection.
        produced += event.characters
        const starting = phase === "thinking"
        phase = "generating"
        report("generating", now, starting)
        continue
      }
      if (event.kind === "reasoning") {
        thought += event.delta.length
        const starting = phase !== "thinking"
        phase = "thinking"
        report("thinking", now, starting)
        continue
      }
      yield event
    }
  }
}
