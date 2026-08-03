/**
 * A fault: the machine refusing an act, as control flow. Dispatch catches
 * it and appends a result block with { fault: true } — the #GP analog (§6);
 * fault-ness is a field on the block, never a prefix to sniff. A primitive
 * of its own so every organ of the machine — the calling convention, the
 * systools, the run lifecycle — throws one kind without importing another.
 *
 * Rust: a unit error type.
 */
export class Fault extends Error {}

export function fault(message: string): never {
  throw new Fault(message)
}
