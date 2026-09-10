import type { Json as JsonValue } from "../utils/json.ts"

export type FocusHolder = "user" | "model"

export const USER_FOCUS_TTL_MS = 5000

export const MODEL_FOCUS_WALL_MS = 150_000

export class Focus {
  private held: { holder: FocusHolder; until: number } | undefined
  private readonly now: () => number

  constructor(now: () => number) {
    this.now = now
  }

  private current(): Readonly<{ holder: FocusHolder; expiresInMs: number }> | undefined {
    if (this.held === undefined) return undefined
    const left = this.held.until - this.now()
    if (left <= 0) return undefined
    return { holder: this.held.holder, expiresInMs: left }
  }

  holder(): FocusHolder | undefined {
    return this.current()?.holder
  }

  claim(holder: FocusHolder, ttlMs: number): JsonValue | undefined {
    const live = this.current()
    if (live !== undefined && live.holder !== holder) return refusalOf(live)
    this.held = { holder, until: this.now() + ttlMs }
    return undefined
  }

  refresh(holder: FocusHolder, ttlMs: number): void {
    if (this.current()?.holder === holder) this.held = { holder, until: this.now() + ttlMs }
  }

  release(holder: FocusHolder): void {
    if (this.current()?.holder === holder) this.held = undefined
  }

  refusalFor(asks: FocusHolder): JsonValue | undefined {
    const live = this.current()
    if (live === undefined || live.holder === asks) return undefined
    return refusalOf(live)
  }
}

const refusalOf = (live: Readonly<{ holder: FocusHolder; expiresInMs: number }>): JsonValue => ({
  code: "focus_held",
  message:
    live.holder === "user"
      ? `the user recently interacted in the live view — this act was refused BEFORE dispatch (nothing executed); read-only calls still answer; the hold expires within ${live.expiresInMs}ms unless the user continues`
      : "the model is operating this view — the input was refused so a half-finished operation is never crossed; it lands again the moment the model's turn settles or expires",
  detail: { holder: live.holder, expiresInMs: live.expiresInMs },
})
