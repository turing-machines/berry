import type { TracePage, WireStreamEvent } from "../../../server/wire.ts"
import { wireCalls } from "../../../server/wire.ts"

/**
 * THE ACTIVITY — what the machine is doing now, one derivation for every
 * gauge the client draws (the feed's tail, the composer's stop, the state
 * panel's status). Two sources, one reading: the PAGE is Memory's truth
 * (a queued input, a trap standing under its running handlers, the halt,
 * the close) and the TRANSIENT is the cycle in flight (the pass started,
 * the reasoning's volume, the words as they form). Provisional where the transient is, exact where
 * memory is — and memory always wins: a page whose tip moved past the
 * transient's turn withdraws it.
 */

/** The transient as the client holds it: the pass under one turn. */
export type Transient = Readonly<{
  turn?: string
  /** the request is on the wire (a `start` was heard for this turn) */
  started: boolean
  text: string
  reasoning: number
  /** the call the model is writing: its name and the running size of its arguments */
  call?: Readonly<{ name: string; chars: number }>
}>

/** One event folded into the transient — the reader's fold of the stream
 * endpoint's frames, newest wins, `abort` withdraws the words and keeps
 * the turn. */
export const transientOf = (held: Transient | undefined, event: WireStreamEvent): Transient | undefined => {
  const fresh: Transient = { ...(event.turn === undefined ? {} : { turn: event.turn }), started: false, text: "", reasoning: 0 }
  const same = held !== undefined && held.turn === event.turn ? held : fresh
  switch (event.kind) {
    case "start":
      return { ...fresh, started: true }
    case "delta":
      return { ...same, started: true, text: same.text + event.text }
    case "reasoning":
      return { ...same, started: true, reasoning: event.chars }
    case "call":
      return { ...same, started: true, call: { name: event.name, chars: event.chars } }
    case "done":
      return held // the record follows: the memory notification replaces the ghost
    case "abort":
      return fresh // the words, the reasoning and the call withdrawn; the turn kept
  }
}

export type Activity =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "closed" }>
  /** busy in the committed view, nothing heard yet: the input queued, the loop between looks */
  | Readonly<{ kind: "pending" }>
  /** the pass is on the wire, no token yet — the pre-flow window */
  | Readonly<{ kind: "request" }>
  | Readonly<{ kind: "reasoning"; chars: number }>
  /** the words as they form — the ghost, with the spinner under it (the pass is open until `done`); `call` when the model went on to write a call after them */
  | Readonly<{ kind: "answer"; text: string; call?: Readonly<{ name: string; chars: number }> }>
  /** the model writes a call and no words: the tool's name and the volume of its arguments so far */
  | Readonly<{ kind: "call"; name: string; chars: number }>
  /** a trap stands unanswered under its running handlers — read off the tip */
  | Readonly<{ kind: "trap"; tools: readonly string[] }>

/** The tools the tip's output called, in issue order — an unanswered call
 * at the tip is a handler running. */
const toolsOf = (page: TracePage): readonly string[] | undefined => {
  if (page.tip === undefined) return undefined
  const tip = page.trace.find((block) => block.id === page.tip)
  if (tip === undefined || tip.body.kind !== "output") return undefined
  const tools = wireCalls(tip.body.completion).map((held) => held.tool)
  return tools.length === 0 ? undefined : tools
}

export const activityOf = (page: TracePage | undefined, transient: Transient | undefined): Activity => {
  if (page === undefined) return { kind: "idle" }
  if (page.status === "closed") return { kind: "closed" }
  if (transient !== undefined && transient.text !== "") return { kind: "answer", text: transient.text, ...(transient.call === undefined ? {} : { call: transient.call }) }
  if (transient?.call !== undefined) return { kind: "call", ...transient.call }
  if (transient !== undefined && transient.reasoning > 0) return { kind: "reasoning", chars: transient.reasoning }
  if (transient?.started === true) return { kind: "request" }
  if (!page.busy) return { kind: "idle" }
  const tools = toolsOf(page)
  // status is the working frame's own to show — a closed call's run is
  // spoken by its spinning chip, never twice: only outside tools are
  // named here, and a busy line whose work is child frames draws nothing
  if (tools !== undefined) return { kind: "trap", tools: tools.filter((tool) => tool !== "call") }
  return page.frames.some((row) => row.frame !== undefined && row.state === "current") ? { kind: "trap", tools: [] } : { kind: "pending" }
}

/** The activity's one line of chrome — the tail chip and the status row
 * read the same words. `model` names the model answering now. */
const callLabel = (call: Readonly<{ name: string; chars: number }>): string => `calling ${call.name} · ${call.chars}`
export const activityLabel = (activity: Activity, model: string): string | undefined => {
  switch (activity.kind) {
    case "idle":
    case "closed":
      return undefined
    case "answer":
      return activity.call === undefined ? "answering" : callLabel(activity.call) // the pass is open: the chip spins under the ghost — and names the call once one forms
    case "call":
      return callLabel(activity)
    case "pending":
      return "working"
    case "request":
      return `waiting for ${model}`
    case "reasoning":
      return `thinking · ${activity.chars}`
    case "trap":
      // an all-call bundle draws NO line: the chips carry the whole story
      return activity.tools.length === 0 ? undefined : `running ${activity.tools.join(", ")}`
  }
}
