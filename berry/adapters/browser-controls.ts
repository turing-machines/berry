type Control = { kind: string; value: any; key: string | undefined; done?: () => void; fail?: (error: unknown) => void }

/** Pending state may be replaced; clicks, keys and driver reads are ordering barriers. */
export class BrowserControls {
  readonly #queue: Control[] = []
  readonly #ready: Promise<void>
  readonly #apply: (kind: string, value: any) => Promise<void>
  readonly #fault: (error: unknown) => void
  #running = false
  #failed = false

  constructor(ready: Promise<void>, apply: (kind: string, value: any) => Promise<void>, fault: (error: unknown) => void) {
    this.#ready = ready
    this.#apply = apply
    this.#fault = fault
    void ready.catch(error => this.#stop(error))
  }

  push(kind: string, value: any): void {
    const key = kind === "geometry" || kind === "viewers" ? kind
      : kind === "input" && value?.kind === "mouse" && value.type === "mouseMoved" && !value.buttons ? "motion" : undefined
    if (key !== undefined) {
      for (let i = this.#queue.length - 1; i >= 0; i--) {
        if (this.#queue[i]!.key === undefined) break
        if (this.#queue[i]!.key === key) { this.#queue.splice(i, 1); break }
      }
    }
    this.#enqueue({ kind, value, key })
  }

  barrier(): Promise<void> {
    return new Promise((done, fail) => this.#enqueue({ kind: "barrier", value: null, key: undefined, done, fail }))
  }

  #enqueue(control: Control): void {
    if (this.#failed) throw new Error("Browser input has ended")
    if (this.#queue.length >= 64) throw new Error("Browser discrete input queue exceeded")
    this.#queue.push(control)
    if (!this.#running) void this.#drain()
  }

  async #drain(): Promise<void> {
    this.#running = true
    try {
      await this.#ready
      while (this.#queue.length) {
        const control = this.#queue.shift()!
        if (control.done) control.done()
        else await this.#apply(control.kind, control.value)
      }
    } catch (error) { this.#stop(error) }
    finally { this.#running = false }
  }

  #stop(error: unknown): void {
    if (this.#failed) return
    this.#failed = true
    for (const control of this.#queue.splice(0)) control.fail?.(error)
    this.#fault(error)
  }
}
