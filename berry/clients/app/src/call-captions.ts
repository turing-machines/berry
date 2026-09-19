export type CallCaptions = Readonly<{ sessid?: string; heard: string; said: string }>
const NONE: CallCaptions = { heard: "", said: "" }
/** A side's words stay this long after the machine says the record holds them, the time the feed takes to show
 * the row that replaces them. */
const HANDOVER_MS = 1500

/** What a call hears and says before the record holds it: the machine sends each side's unrecorded words whole, the
 * call's transcript shows them at once, and the record's own rows take their place. */
export class CallCaptionStore {
  #snapshot: CallCaptions = NONE
  readonly #listeners = new Set<() => void>()
  readonly #fading: { heard: ReturnType<typeof setTimeout> | undefined; said: ReturnType<typeof setTimeout> | undefined } = { heard: undefined, said: undefined }

  readonly snapshot = (): CallCaptions => this.#snapshot
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  begin(sessid: string): void { this.#clear(); this.#change({ sessid, heard: "", said: "" }) }
  end(): void { this.#clear(); this.#change(NONE) }

  caption(side: "heard" | "said", text: string): void {
    clearTimeout(this.#fading[side])
    this.#fading[side] = undefined
    if (text !== "") { this.#change({ ...this.#snapshot, [side]: text }); return }
    // The record holds the words now; they stand until the feed has had the time to show its row.
    this.#fading[side] = setTimeout(() => { this.#fading[side] = undefined; this.#change({ ...this.#snapshot, [side]: "" }) }, HANDOVER_MS)
  }

  /** The feed grew: a side whose words the record already holds gives way to the row at once. */
  recorded(): void {
    for (const side of ["heard", "said"] as const) if (this.#fading[side] !== undefined) {
      clearTimeout(this.#fading[side])
      this.#fading[side] = undefined
      this.#change({ ...this.#snapshot, [side]: "" })
    }
  }

  #clear(): void { for (const side of ["heard", "said"] as const) { clearTimeout(this.#fading[side]); this.#fading[side] = undefined } }
  #change(next: CallCaptions): void {
    if (next.sessid === this.#snapshot.sessid && next.heard === this.#snapshot.heard && next.said === this.#snapshot.said) return
    this.#snapshot = next
    for (const listener of this.#listeners) listener()
  }
}

export const callCaptions = new CallCaptionStore()
