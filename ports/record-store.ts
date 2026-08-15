import type { RecordCommit } from "../core/store-model.ts"
import type { RecordSnapshot } from "../core/store-model.ts"

export type { RecordSnapshot } from "../core/store-model.ts"

/**
 * The record port (§5): one read gesture — `snapshot()` exposes one
 * complete commit boundary (§5.4) as the read-only RecordSnapshot
 * surface — and one write gesture, the atomic commit. No paths, handles,
 * transactions or adapter errors cross here (§5.10); adapter failures
 * surface as common storage faults.
 *
 * §6.3 protocol: a commit whose HeadChange asserts a stale fence rejects
 * with the fault code `head_fence_lost` (core/store-model.ts mints it);
 * its detail is load-bearing cross-layer shape — `detail.head` names the
 * lost Head, `detail.expected` carries the asserted `{ tip, epoch }`,
 * `detail.observed` the current `{ tip, epoch } | null` — dispatch and
 * recovery distinguish their own lost fence from a foreign one by
 * `detail.head`.
 */
export interface RecordStore {
  /** §5.13: the record LINE's identity — minted once when the store's
   * life begins, stable across reopen, gone with the store: a fresh
   * store is a fresh line. It names the store's LIFE, never any
   * content (no block id derives from it); surfaces scope their
   * glass-local memory to it, so an arrangement never outlives the
   * line whose entities it references. */
  readonly line: string
  snapshot(): Promise<RecordSnapshot>
  commit(change: RecordCommit): Promise<void>
}
