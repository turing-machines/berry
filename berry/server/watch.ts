import type { Hash } from "../tape/hash.ts"
import { mintHash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"

/**
 * The watchable tape: a port-side decorator (§8). THE TAPE ACTIVATES — a
 * client subscription rides the append itself, so pushing needs no second
 * mechanism. The core stays untouched: watching is a reader's concern,
 * never the machine's. A deduplicated append notifies nobody — identical
 * content is not a new write.
 */
export class WatchableTape implements Tape {
  private readonly inner: Tape
  private readonly watchers = new Set<(hash: Hash) => void>()

  constructor(inner: Tape) {
    this.inner = inner
  }

  /** Subscribe to every landed write; returns the unsubscribe. */
  watch(watcher: (hash: Hash) => void): () => void {
    this.watchers.add(watcher)
    return () => this.watchers.delete(watcher)
  }

  append(bytes: Uint8Array): Hash {
    const hash = mintHash(bytes)
    let known = true
    try {
      this.inner.read(hash)
    } catch {
      known = false
    }
    const landed = this.inner.append(bytes)
    if (!known) for (const watcher of this.watchers) watcher(landed)
    return landed
  }

  read(hash: Hash): Uint8Array {
    return this.inner.read(hash)
  }

  scan(after?: Hash): Iterable<Hash> {
    return this.inner.scan(after)
  }
}
