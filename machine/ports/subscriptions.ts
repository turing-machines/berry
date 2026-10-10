// Notifications are transient wakeups. A subscriber reads accepted state from
// its owner; this collection neither buffers data nor records another cursor.
type Registration = Readonly<{notify(error?: Error): void; release(): void}>

export class Subscriptions {
  readonly #subscribers = new Map<string, Set<Registration>>()
  #closed: Error | undefined

  watch(id: string, notify: (error?: Error) => void): () => void {
    if (this.#closed) throw this.#closed
    let subscribers = this.#subscribers.get(id)
    if (!subscribers) { subscribers = new Set(); this.#subscribers.set(id, subscribers) }
    // A registration owns membership, independently of callback or topic name.
    // Its release can never remove a later collection under the same name.
    const registration: Registration = {notify, release: () => {
      subscribers.delete(registration)
      if (!subscribers.size && this.#subscribers.get(id) === subscribers) this.#subscribers.delete(id)
    }}
    subscribers.add(registration)
    return registration.release
  }
  notify(id: string): void {
    const subscribers = this.#subscribers.get(id)
    if (!subscribers) return
    // Reentrant registration waits for the next publication; released members
    // do not receive an already admitted notification after withdrawal.
    for (const registration of [...subscribers]) {
      if (this.#closed) return
      if (!subscribers.has(registration)) continue
      try { registration.notify() } catch { registration.release() }
    }
  }
  close(error: Error): void {
    if (this.#closed) return
    this.#closed = error
    const registrations = [...this.#subscribers.values()].flatMap(subscribers => {
      const held = [...subscribers]
      subscribers.clear()
      return held
    })
    this.#subscribers.clear()
    for (const registration of registrations) try { registration.notify(error) } catch {}
  }
}
