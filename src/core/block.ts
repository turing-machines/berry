/**
 * The data model of the tape. Pure types — no platform, no I/O.
 * Rust: these are plain structs and an enum.
 */

export type Hash = string

export type BlockType =
  | 'user' // input from the outside
  | 'assistant' // what a model produced
  | 'call' // a tool invocation
  | 'result' // what the invocation returned; two parents when it merges a branch
  | 'mount' // an entry for a region of the image
  | 'ref' // a durable name bound to a block
  | 'data' // raw bytes (base64) put on the tape; never enters a window

/**
 * What gets addressed. Field order is part of the address: the hash is taken
 * over the serialized body exactly as laid out here.
 */
export type BlockBody = {
  type: BlockType
  payload: any
  by: string // provenance: which model or actor produced this
  /**
   * The first parent is the continuation of this block's branch; any other
   * parent attaches content (a merge). Every kernel walk that needs an order
   * follows the first-parent chain.
   */
  parents: Hash[]
}

export type Block = BlockBody & { hash: Hash }
