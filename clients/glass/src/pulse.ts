import type { Activity } from "../../../server/wire.ts"

/**
 * The head's sign of life — ONE derivation from the machine's own
 * registers (the activity register, the served queue) to the pill, the
 * spinner and the label. The glass never re-decides and never invents:
 * a rested head with a governing fault is STALLED even while debt sits
 * queued (a pill once read `working` from a bare count and buried the
 * stall the register was stating, so a dead head spun forever), and
 * nothing spins unless the machine is busy or actually owes a pass.
 */
export type Pulse = Readonly<{ pill: "offline" | "working" | "stalled" | "resting"; spins: boolean }>

export const pulseOf = (input: Readonly<{ online: boolean; closed: boolean; activity: Activity; queued: number }>): Pulse => {
  const { online, closed, activity, queued } = input
  if (!online) return { pill: "offline", spins: false }
  if (closed) return { pill: "resting", spins: false }
  if (activity.busy) return { pill: "working", spins: true }
  // §10.13: the register keeps the governing fault until ingress
  // re-arms the head — the stall speaks BEFORE any queued count, or a
  // rested head wears a working face it can never honor.
  if (activity.fault !== null) return { pill: "stalled", spins: false }
  if (queued > 0) return { pill: "working", spins: true }
  return { pill: "resting", spins: false }
}

/** §10.10: progress speaks tokens — the live tick is the stream-side
 * estimate and wears the `~`; the in/out pair is the provider's word. */
const tok = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`)

/** §10.7: the label names the machine's actual state — a resting head,
 * a working one and a climbing ladder must never look alike. The
 * register's phases speak first; a head not yet busy states the debt
 * the machine itself serves: input waiting in the queue. */
export const activityLabel = (activity: Activity, queued = 0): string => {
  if (activity.busy) {
    if (activity.phase === "retrying") {
      // §10.7: the CAUSE rides the label — a live operator stared at a
      // bare "model_transport" for twenty-four minutes while the
      // register held the provider's whole explanation.
      const detail = activity.fault?.detail
      const cause =
        typeof detail === "object" && detail !== null && typeof (detail as { message?: unknown }).message === "string"
          ? ` — ${((detail as { message: string }).message).slice(0, 110)}`
          : ""
      return `retrying · ${activity.fault?.code ?? "wire fault"}${cause} · next try in ${Math.max(1, Math.round((activity.retryDelayMs ?? 0) / 1000))}s`
    }
    if (activity.phase === "reasoning") return `reasoning · ~${tok(activity.reasoningTokens)} tok`
    if (activity.phase === "tool")
      return activity.usage === null ? "running tools" : `running tools · ${tok(activity.usage.input)} in · ${tok(activity.usage.output)} out`
    if (activity.phase === "generating") return activity.callTokens > 0 ? `writing a call · ~${tok(activity.callTokens)} tok` : "generating"
    return "working"
  }
  // §10.7: an idle head under a STANDING fault must say so — a rested
  // head once showed a bare "queued · 1" for half a minute while the
  // register held the whole stall story.
  if (activity.fault !== null) return `stalled · ${activity.fault.code}${queued > 0 ? ` · queued ${queued}` : ""}`
  if (queued > 0) return `queued · ${queued}`
  return "working"
}
