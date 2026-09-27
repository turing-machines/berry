// Notifications are transient wakeups. A subscriber reads accepted state from
// its owner; this collection neither buffers data nor records another cursor.
export class Subscriptions {
  readonly #subscribers = new Map<string, Set<(error?: Error) => void>>()
  watch(id: string, notify: (error?: Error) => void): () => void {
    let subscribers = this.#subscribers.get(id)
    if (!subscribers) { subscribers = new Set(); this.#subscribers.set(id, subscribers) }
    subscribers.add(notify)
    return () => {
      subscribers.delete(notify)
      if (!subscribers.size) this.#subscribers.delete(id)
    }
  }
  notify(id: string): void {
    const subscribers = this.#subscribers.get(id)
    if (!subscribers) return
    for (const notify of subscribers) try { notify() } catch { subscribers.delete(notify) }
    if (!subscribers.size) this.#subscribers.delete(id)
  }
  close(error: Error): void {
    for (const subscribers of this.#subscribers.values()) for (const notify of subscribers) try { notify(error) } catch {}
    this.#subscribers.clear()
  }
}
