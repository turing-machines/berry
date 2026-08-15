import type { JsonValue } from "../../core/json.ts"

/**
 * Focus (§12): who controls a view right now — the human at the glass
 * or the model driving through tools. ONE variable per view:
 * `{holder, until} | none`. A double holder is unrepresentable; every
 * claim expires, so an orphaned claim releases by silence — the
 * sliding-window law a live tape bought when a latch held a line's
 * mutations hostage while the user sat in the chat box.
 *
 * Claims are the two operators' own gestures: the human's — REAL
 * interaction CREATES the claim, presence heartbeats only RENEW one
 * already standing (§12.11: a hover never claims, and neither does a
 * pane that merely took OS focus by mounting — a live desktop's fresh
 * attach pane held OS focus from birth and the machine refused the
 * model's first act as "the user recently interacted" over a user who
 * had touched nothing); the model's — the guard's `before`, held
 * through observation and presentation proof, released at `after`.
 * The market's converged canon renders here structurally: control is
 * arbitrated by expiring grants, never negotiated per event; "take
 * over" and "the agent is operating" are the two sides of one
 * variable.
 *
 * Every verdict derives from ONE read of the variable: a refusal
 * names the holder that was actually observed, never a fabricated
 * one — visibility is evidence, and so is a hold (a check-then-ask
 * pair once read the variable twice and could disagree with itself
 * across an expiry).
 */

export type FocusHolder = "user" | "model"

/** The human's claim window. The viewer's heartbeat pace DERIVES from
 * this (half the window — cast-page.ts), so a beat always lands inside
 * one TTL; real input refreshes the same window. */
export const USER_FOCUS_TTL_MS = 5000
/** The model's claim wall: an admitted mutation may run long (the
 * gateway's execution wall), and a driver that died between `before`
 * and `after` must release by silence, not hold forever. */
export const MODEL_FOCUS_WALL_MS = 150_000

export class Focus {
  private held: { holder: FocusHolder; until: number } | undefined
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** THE one read: the live claim at one instant — expired is NONE,
   * structurally; every public answer derives from one call of this. */
  private current(): Readonly<{ holder: FocusHolder; expiresInMs: number }> | undefined {
    if (this.held === undefined) return undefined
    const left = this.held.until - this.now()
    if (left <= 0) return undefined
    return { holder: this.held.holder, expiresInMs: left }
  }

  holder(): FocusHolder | undefined {
    return this.current()?.holder
  }

  /** Claim or refresh for `holder`: undefined on success; while the
   * OTHER operator holds, the refusal derived from that same read —
   * symmetry is the whole point of the variable. */
  claim(holder: FocusHolder, ttlMs: number): JsonValue | undefined {
    const live = this.current()
    if (live !== undefined && live.holder !== holder) return refusalOf(live)
    this.held = { holder, until: this.now() + ttlMs }
    return undefined
  }

  /** Presence RENEWS, never creates: extends `holder`'s own standing
   * claim and does nothing otherwise — the structural half of "a
   * hover never claims" (a claim born of mere OS focus is
   * unrepresentable at this seam whatever a client states). */
  refresh(holder: FocusHolder, ttlMs: number): void {
    if (this.current()?.holder === holder) this.held = { holder, until: this.now() + ttlMs }
  }

  /** Release only one's own claim: an operator never unseats the other. */
  release(holder: FocusHolder): void {
    if (this.current()?.holder === holder) this.held = undefined
  }

  /** The refusal the seam speaks to `asks` when the OTHER operator
   * holds — undefined when `asks` is free to act. One read, no claim. */
  refusalFor(asks: FocusHolder): JsonValue | undefined {
    const live = this.current()
    if (live === undefined || live.holder === asks) return undefined
    return refusalOf(live)
  }
}

/** The one refusal every seam speaks when focus is elsewhere: a stable
 * code, the observed holder named, its expiry stated as evidence. */
const refusalOf = (live: Readonly<{ holder: FocusHolder; expiresInMs: number }>): JsonValue => ({
  code: "focus_held",
  message:
    live.holder === "user"
      ? `the user recently interacted in the live view — this act was refused BEFORE dispatch (nothing executed); read-only calls still answer; the hold expires within ${live.expiresInMs}ms unless the user continues`
      : "the model is operating this view — the input was refused so a half-finished operation is never crossed; it lands again the moment the model's turn settles or expires",
  detail: { holder: live.holder, expiresInMs: live.expiresInMs },
})
