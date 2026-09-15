/** Preserve transport order across awaited graph acceptance. A bounded queue
 * fails closed; it never drops a speech occurrence and processes its reply. */
export class LiveIngress {
  readonly #fault: (error: Error) => void
  #tail = Promise.resolve()
  #pending = 0
  #bytes = 0
  #failed = false

  constructor(fault: (error: Error) => void) { this.#fault = fault }

  push(bytes: number, action: () => Promise<void>): void {
    if (this.#failed) return
    if (!Number.isSafeInteger(bytes) || bytes < 0 || this.#pending >= 128 || this.#bytes + bytes > 8 * 1024 * 1024) {
      this.#fail(new Error("live ingress capacity exceeded"))
      return
    }
    this.#pending++
    this.#bytes += bytes
    this.#tail = this.#tail.then(async () => { if (!this.#failed) await action() })
      .catch(error => this.#fail(error instanceof Error ? error : new Error("live ingress failed")))
      .finally(() => { this.#pending--; this.#bytes -= bytes })
  }

  #fail(error: Error): void {
    if (this.#failed) return
    this.#failed = true
    this.#fault(error)
  }
}
