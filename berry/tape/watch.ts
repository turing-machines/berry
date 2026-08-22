import type { Hash } from "./hash.ts"
import type { Block, Draft } from "./block.ts"
import type { Tape } from "./tape.ts"
import type { BlobStore } from "./blob-store.ts"

/**
 * The watchable tape: a decorator over any tape. THE TAPE ACTIVATES — a
 * subscription rides the append itself, so nothing needs a second
 * mechanism to learn of a write: a monitor's wait is a monotone predicate
 * re-evaluated on every append. The notification carries the address and
 * nothing else — not whether it was new, not who wrote it (the append
 * itself never answers "was it new": Herlihy level 1) — so a repeated
 * append notifies too; monotone predicates do not mind.
 */
export class WatchableTape implements Tape {
  private readonly inner: Tape
  private readonly watchers = new Set<(hash: Hash) => void>()

  constructor(inner: Tape) {
    this.inner = inner
  }

  get leaves(): BlobStore {
    return this.inner.leaves
  }

  /** Subscribe to every append; returns the unsubscribe. */
  watch(watcher: (hash: Hash) => void): () => void {
    this.watchers.add(watcher)
    return () => this.watchers.delete(watcher)
  }

  // the port's functions stand alone (`tape.read` is handed around as a BlockReader), so each is bound
  readonly append = (draft: Draft): Hash => {
    const hash = this.inner.append(draft)
    for (const watcher of this.watchers) watcher(hash)
    return hash
  }

  readonly read = (hash: Hash): Block | undefined => this.inner.read(hash)

  readonly has = (hash: Hash): boolean => this.inner.has(hash)
}
