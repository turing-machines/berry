import type { Block } from "../core/block.ts"
import type { BlockId } from "../core/codec.ts"
import type { HeadName, RefName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { RefState } from "../core/ref.ts"

/**
 * The one storage boundary (§3): block records, current Refs and current Head
 * state persist through this port, and appending blocks plus changing
 * affected Refs and Heads is one atomic commit. Contains no paths, file
 * handles, SQL transactions or adapter-specific errors.
 */
export type RecordSnapshot = Readonly<{
  /** One logical commit boundary; the base of a StepView. */
  commit: number
}>

/**
 * Head changes with operation-specific preconditions (§3). Storage law 2:
 * one commit composes at most one HeadChange per Head, so intra-commit
 * mutation order is never implicit.
 */
export type HeadChange =
  | Readonly<{
      /** Explicit local state (§3 storage law 9). A Head name is a durable
       * identity: creating an already used name faults, even closed (§4). */
      kind: "create"
      state: HeadState
    }>
  | Readonly<{
      /** Compare-and-set advancement (§4); `close: true` additionally closes
       * the Head in the same change, for self-close and terminalization. */
      kind: "advance"
      name: HeadName
      expectedTip: BlockId
      expectedEpoch: number
      nextTip: BlockId
      dequeueCount: number
      close?: true
    }>
  | Readonly<{
      /** Input enqueue appends to the FIFO without invalidating a running
       * Step (§3); the blocks must be visible in the snapshot or created in
       * this same commit, so no dangling input can persist (§4). */
      kind: "enqueue"
      name: HeadName
      blocks: readonly BlockId[]
    }>
  | Readonly<{
      /** Ingress fence (§4): increments epoch; optionally enqueues a cause
       * atomically. */
      kind: "interrupt"
      name: HeadName
      cause?: BlockId
    }>
  | Readonly<{
      /** Close without advancing: fences work on another Head whose tip does
       * not move in this commit (§4). */
      kind: "close"
      name: HeadName
      expectedEpoch: number
    }>

export type RecordCommit = Readonly<{
  blocks: readonly Block[]
  /** Ordered successful `sys_ref` result BlockIds to apply locally (§3
   * storage laws 6-8). Importing blocks alone never mutates Refs. */
  applyRefs: readonly BlockId[]
  headChanges: readonly HeadChange[]
}>

export interface RecordStore {
  snapshot(): Promise<RecordSnapshot>
  getBlock(at: RecordSnapshot, id: BlockId): Promise<Block | undefined>
  getRef(at: RecordSnapshot, name: RefName): Promise<RefState | undefined>
  getHead(at: RecordSnapshot, name: HeadName): Promise<HeadState | undefined>
  /** Captured HeadStates in canonical HeadName byte order; exists for boot
   * and recovery, not Step scheduling (§3). */
  listHeads(at: RecordSnapshot): AsyncIterable<HeadState>
  /** Atomic: a conflicting commit fails without partially appending blocks
   * or changing any Ref or Head (§3 storage law 1). */
  commit(change: RecordCommit): Promise<void>
}
