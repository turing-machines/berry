import type { TracePage, WireStreamEvent } from "../../../server/wire.ts"
import { callsOf } from "../../../server/wire.ts"

/**
 * THE ACTIVITY — what the machine is doing now, one derivation for every
 * gauge the client draws (the feed's tail, the composer's stop, the state
 * panel's status). Two sources, one reading: the PAGE is the tape's truth
 * (a queued input, a trap standing under its running handlers, the halt,
 * the close) and the TRANSIENT is the cycle in flight (the pass started,
 * the reasoning's volume, the words as they form, the loop's word when a
 * pass could not run). Provisional where the transient is, exact where
 * the tape is — and the tape always wins: a page whose tip moved past the
 * transient's turn withdraws it.
 */

/** The transient as the client holds it: the pass under one turn. */
export type Transient = Readonly<{
  turn?: string
  /** the request is on the wire (a `start` was heard for this turn) */
  started: boolean
  text: string
  reasoning: number
  /** the loop's last word on this turn — a pass that could not run */
  fault?: Readonly<{ fault: string; hint?: string; backoffMs?: number }>
}>

/** One event folded into the transient — the reader's fold of the stream
 * endpoint's frames, newest wins, `abort` withdraws the words and keeps
 * the turn so the loop's word that follows it lands on the same turn. */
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
    case "done":
      return held // the record follows: the tape notification replaces the ghost
    case "abort":
      return { ...same, started: false, text: "", reasoning: 0 }
    case "fault": {
      const hint = event.detail["hint"]
      const backoffMs = event.detail["backoffMs"]
      return {
        ...same,
        started: false,
        text: "",
        reasoning: 0,
        fault: {
          fault: event.fault,
          ...(typeof hint === "string" ? { hint } : {}),
          ...(typeof backoffMs === "number" ? { backoffMs } : {}),
        },
      }
    }
  }
}

export type Activity =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "closed" }>
  /** busy by the tape, nothing heard yet: the input queued, the loop between looks */
  | Readonly<{ kind: "pending" }>
  /** the pass is on the wire, no token yet — the pre-flow window */
  | Readonly<{ kind: "request" }>
  | Readonly<{ kind: "reasoning"; chars: number }>
  /** the words as they form — the ghost */
  | Readonly<{ kind: "answer"; text: string }>
  /** a trap stands unanswered under its running handlers — read off the tip */
  | Readonly<{ kind: "trap"; tools: readonly string[] }>
  /** the loop's word: the pass could not run — retrying, or stated */
  | Readonly<{ kind: "fault"; fault: string; hint?: string; backoffMs?: number }>

/** The tools the tip's output called, in issue order — an unanswered call
 * at the tip is a handler running. */
const toolsOf = (page: TracePage): readonly string[] | undefined => {
  if (page.tip === undefined) return undefined
  const tip = page.trace.find((block) => block.id === page.tip)
  if (tip === undefined || tip.body.kind !== "output") return undefined
  const tools = callsOf(tip.body.completion).map((held) => held.tool)
  return tools.length === 0 ? undefined : tools
}

export const activityOf = (page: TracePage | undefined, transient: Transient | undefined): Activity => {
  if (page === undefined) return { kind: "idle" }
  if (page.status === "closed") return { kind: "closed" }
  if (transient?.fault !== undefined) return { kind: "fault", ...transient.fault }
  if (transient !== undefined && transient.text !== "") return { kind: "answer", text: transient.text }
  if (transient !== undefined && transient.reasoning > 0) return { kind: "reasoning", chars: transient.reasoning }
  if (transient?.started === true) return { kind: "request" }
  if (!page.busy) return { kind: "idle" }
  const tools = toolsOf(page)
  return tools === undefined ? { kind: "pending" } : { kind: "trap", tools }
}

/** The activity's one line of chrome — the tail chip and the status row
 * read the same words. `model` names the model answering now. */
export const activityLabel = (activity: Activity, model: string): string | undefined => {
  switch (activity.kind) {
    case "idle":
    case "closed":
    case "answer":
      return undefined
    case "pending":
      return "working"
    case "request":
      return `waiting for ${model}`
    case "reasoning":
      return `thinking · ${activity.chars}`
    case "trap":
      return activity.tools.length === 0 ? "running the trap" : `running ${activity.tools.join(", ")}`
    case "fault":
      return activity.backoffMs !== undefined
        ? `${activity.fault} — retrying in ${Math.max(1, Math.round(activity.backoffMs / 1000))} s`
        : activity.hint !== undefined
          ? `${activity.fault} — ${activity.hint}`
          : activity.fault
  }
}
