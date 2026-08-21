import type { Hash } from "./hash.ts"
import type { Tape } from "./tape.ts"

/**
 * The watchable tape: a decorator over any tape (§6, §8). THE TAPE
 * ACTIVATES — a subscription rides the append itself, so nothing needs a
 * second mechanism to learn of a write: the loop takes its look from it
 * (processor/loop.ts, `activate`) and the endpoint notifies its clients
 * off the same append. The tape itself stays untouched: watching is a
 * reader's concern. A deduplicated append notifies nobody — identical
 * content is not a new write.
 */
export class WatchableTape implements Tape {
  private readonly inner: Tape
  private readonly emitter = new Set<(hash: Hash) => void>()

  constructor(inner: Tape) {
    this.inner = inner
  }

  /** Subscribe to every committed write; returns the unsubscribe. */
  watch(watcher: (hash: Hash) => void): () => void {
    this.emitter.add(watcher)
    return () => this.emitter.delete(watcher)
  }

  append(bytes: Uint8Array): Hash {
    // the scan IS the order: a new write lengthens it, a repeat does not
    const before = this.inner.scan().length
    const committed = this.inner.append(bytes)
    if (this.inner.scan().length !== before) for (const watcher of this.emitter) watcher(committed)
    return committed
  }

  read(hash: Hash): Uint8Array {
    return this.inner.read(hash)
  }

  scan(): readonly Hash[] {
    return this.inner.scan()
  }
}
