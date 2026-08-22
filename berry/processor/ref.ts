import type { Hash } from "../tape/hash.ts"

/**
 * The durable root (P§4.6): regardless of how the head is found in the
 * store — it cannot be: no node names the tip (T6) and the tape has no
 * scan (M4) — one mutable, non-content-addressed cell outside the DAG holds
 * one name. Without a monitor it is the head of the one computation; with
 * a monitor it is the head of the monitor's own chain (the run-queue block)
 * from which every process head is read. The implementation — a file with
 * atomic replace — is the world's (D7); the processor knows the interface.
 */
export interface RefStore {
  read(): Hash | undefined
  write(hash: Hash): void
}
