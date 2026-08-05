/**
 * The data model of the tape. Pure types — no platform, no I/O.
 * Rust: these are plain structs and an enum.
 */

export type Hash = string

export type BlockType =
  | 'user' // addressed to the line's owner: outside words, a call's args seed, or the core's fault report — authorship is in `by`
  | 'assistant' // what a model produced
  | 'call' // a tool invocation
  | 'result' // what the invocation returned; two parents when it merges a callee's trajectory
  | 'set' // a key set to a value — the image folds from these; an entry point rides as the second parent
  | 'ref' // a durable name bound to a block
  | 'data' // a reference to raw bytes in the blob store; enters a window as its text head, the bytes materialized per modality

/**
 * What gets addressed. The address is canonical — key order is free: the hash
 * covers the canonically serialized header, which commits to the payload by
 * the payload's own canonical hash. The exact preimage is frozen in
 * docs/block.md.
 */
export type BlockBody = {
  type: BlockType
  payload: any
  by: string // provenance: which model or actor produced this
  /**
   * The first parent is the continuation of this block's trajectory; any other
   * parent attaches content (a merge). Every core walk that needs an order
   * follows the first-parent chain.
   */
  parents: Hash[]
}

export type Block = BlockBody & { hash: Hash }
