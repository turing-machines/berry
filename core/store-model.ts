import { fault, isFault } from "./fault.ts"
import { isJsonObject } from "./json.ts"
import type { BlockId } from "./codec.ts"
import type { Block } from "./block.ts"
import { BLOB_TYPE, GRAPH_PARENT_UNKNOWN, MESSAGE_TYPE, PROCESS_TYPE } from "./block.ts"
import type { HeadName } from "./names.ts"
import { decodeProcessId } from "./names.ts"
import type { HeadState } from "./head.ts"
import { HEAD_CLOSED, isLawfulEpoch } from "./head.ts"
import type { Message, ToolResult } from "./message.ts"
import { decodeMessage } from "./message.ts"
import { decodeBlobRecord, verifyBlobRecordSize } from "./blob.ts"
import { decodeProcessRecord } from "./process.ts"
import { checkExposedParents } from "./graph.ts"

/**
 * One composed HeadChange per Head per commit (§5.2): asserts `expect`
 * (null asserts creation), then sets tip, epoch and status, drops the
 * first `dequeued` queued entries and appends `enqueued`. The store
 * applies it whole or fails the commit; transition legality stays the
 * Head aggregate's (§6.1). No paths, handles or transactions (§5.10).
 */
export type HeadChange = Readonly<{
  name: HeadName
  expect: Readonly<{ tip: BlockId; epoch: number }> | null
  tip: BlockId
  epoch: number
  status: "open" | "closed"
  dequeued: number
  enqueued: readonly BlockId[]
}>

export type RecordCommit = Readonly<{
  blocks: readonly Block[]
  headChanges: readonly HeadChange[]
}>

/** Byte lengths of the blobs a commit's descriptors reference, gathered by
 * the adapter before the pure fold runs (§5.9). */
export type BlobSizes = ReadonlyMap<string, number>

/** §6.3: the CAS fence fault, minted only by the fold below — the shape
 * is cross-layer protocol: `detail.head` names the lost Head,
 * `detail.expected`/`detail.observed` carry `{ tip, epoch } | null`.
 * Every matcher imports the code from here. */
export const HEAD_FENCE_LOST = "head_fence_lost"

/**
 * The read surface a snapshot exposes (§5.4/§5.10): one complete commit
 * boundary, read-only — no `apply`, no paths, handles or transactions.
 * Only storage adapters hold the StoreModel behind it.
 */
export interface RecordSnapshot {
  block(id: BlockId): Block | undefined
  /** Every known BlockId — the enumeration behind §17 Priors 3. */
  blockIds(): Iterable<BlockId>
  head(name: HeadName): HeadState | undefined
  /** Captured HeadStates in canonical name order (§5.12) — boot and
   * recovery read here; scheduling never rescans the store. */
  headsInNameOrder(): readonly HeadState[]
}

/**
 * StoreModel — the one reading of §5: an immutable fold of commits. Block
 * append and Head changes succeed or fail as one atomic commit (§5.1)
 * because `apply` either returns the next model or throws, and a thrown
 * fold has no partial effect to leave. Derived state is rebuildable from
 * the commit log alone (§5.8). The trajectory store (§8) is a fold of
 * the chain itself — the store level holds no name table. Imported
 * blocks alone can create no Head — that moves only through
 * `headChanges` (§5.6). There is no delete (§5.11).
 */
export class StoreModel implements RecordSnapshot {
  private readonly blocks: ReadonlyMap<string, Block>
  private readonly heads: ReadonlyMap<string, HeadState>

  private constructor(blocks: ReadonlyMap<string, Block>, heads: ReadonlyMap<string, HeadState>) {
    this.blocks = blocks
    this.heads = heads
    Object.freeze(this)
  }

  static empty(): StoreModel {
    return new StoreModel(new Map(), new Map())
  }

  block(id: BlockId): Block | undefined {
    return this.blocks.get(id)
  }

  /** Every known BlockId — the enumeration behind §17 Priors 3 teaching:
   * a refusal of an unknown digest reads the nearest known block from
   * here. Read-only; never a second index. */
  blockIds(): Iterable<BlockId> {
    return this.blocks.keys() as Iterable<BlockId>
  }

  head(name: HeadName): HeadState | undefined {
    return this.heads.get(name)
  }

  /** Captured HeadStates in canonical name order (§5.12). */
  headsInNameOrder(): readonly HeadState[] {
    return [...this.heads.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  apply(commit: RecordCommit, blobSizes: BlobSizes): StoreModel {
    const blocks = new Map(this.blocks)
    for (const block of commit.blocks) {
      if (blocks.has(block.id)) continue // idempotent re-admission, no second occurrence (§5.3)
      this.admitBlock(block, blocks, blobSizes)
      blocks.set(block.id, block)
    }

    const heads = new Map(this.heads)
    const headsThisCommit = new Set<string>()
    for (const change of commit.headChanges) {
      if (headsThisCommit.has(change.name)) {
        throw fault("commit_head_repeated", { head: change.name }) // §5.2
      }
      headsThisCommit.add(change.name)
      heads.set(change.name, this.applyHeadChange(change, blocks, heads, commit.blocks.length))
    }

    return new StoreModel(blocks, heads)
  }

  /** §4.7: an admission refusal names the block it refused — a fault
   * thrown N decoders deep is unattributable otherwise, and a live door
   * answered a whole 42-block closure with one naked
   * `store_record_invalid`, leaving the reader to hunt the guilty
   * record by hand. */
  private admitBlock(block: Block, pending: ReadonlyMap<string, Block>, blobSizes: BlobSizes): void {
    try {
      this.admitBlockBody(block, pending, blobSizes)
    } catch (error) {
      if (isFault(error)) {
        const detail = error.fault.detail
        if (detail === undefined) throw fault(error.fault.code, { block: block.id })
        if (isJsonObject(detail) && detail["block"] === undefined) throw fault(error.fault.code, { block: block.id, ...detail })
      }
      throw error
    }
  }

  private admitBlockBody(block: Block, pending: ReadonlyMap<string, Block>, blobSizes: BlobSizes): void {
    for (const parent of block.parents) {
      if (!pending.has(parent)) {
        throw fault(GRAPH_PARENT_UNKNOWN, { block: block.id, parent }) // §4.4
      }
    }
    checkExposedParents(block.type, block.payload, block.parents) // §4.7
    if (block.type === MESSAGE_TYPE) {
      const message = decodeMessage(block.payload)
      if (message.role === "tool_result") this.checkResultClaim(block, message, pending) // §5.7
      return
    }
    if (block.type === BLOB_TYPE) {
      const record = decodeBlobRecord(block.payload)
      const size = blobSizes.get(record.blob)
      if (size === undefined) {
        throw fault("blob_bytes_missing", { blob: record.blob }) // §5.9: never a committed dangling reference
      }
      verifyBlobRecordSize(record, size) // §3.7: the descriptor claims, the bytes decide
      return
    }
    if (block.type === PROCESS_TYPE) {
      const record = decodeProcessRecord(block.payload)
      const launch = decodeProcessId(record.process)
      if (block.parents[0] !== launch.call) {
        throw fault("process_parent_invalid", { expected: launch.call, observed: block.parents[0] ?? null }) // §5.7
      }
      // §5.7: the anchor a ProcessId decodes to is the launching
      // `tool_call` — or the `revived` process record a §11.13 revival
      // chain derives its successor from (the second-generation
      // revival anchors at the first; a boot once died refusing its
      // own machine's lawful chain).
      const anchor = pending.get(launch.call)
      const anchored =
        anchor !== undefined &&
        ((anchor.type === MESSAGE_TYPE && decodeMessage(anchor.payload).role === "tool_call") ||
          (anchor.type === PROCESS_TYPE && decodeProcessRecord(anchor.payload).event === "revived"))
      if (!anchored) {
        throw fault("process_call_invalid", { call: launch.call }) // §5.7
      }
      return
    }
    // Unknown types are transportable and inert (§3.1).
  }

  /**
   * §5.7: a `tool_result.call` names a `tool_call` on its first-parent path
   * with no earlier result there — the store rejects a second (§14.15).
   */
  private checkResultClaim(block: Block, result: ToolResult & { role: "tool_result" }, pending: ReadonlyMap<string, Block>): void {
    let cursor = block.parents[0]
    while (cursor !== undefined) {
      if (cursor === result.call) {
        const call = pending.get(cursor)
        if (call === undefined || call.type !== MESSAGE_TYPE || decodeMessage(call.payload).role !== "tool_call") {
          throw fault("tool_result_call_invalid", { call: result.call })
        }
        return
      }
      const step = pending.get(cursor)
      if (step === undefined) throw fault(GRAPH_PARENT_UNKNOWN, { block: block.id, parent: cursor })
      if (step.type === MESSAGE_TYPE) {
        const message: Message = decodeMessage(step.payload)
        if (message.role === "tool_result" && message.call === result.call) {
          throw fault("tool_result_second", { call: result.call, earlier: step.id })
        }
      }
      cursor = step.parents[0]
    }
    throw fault("tool_result_call_unreachable", { block: block.id, call: result.call })
  }

  /**
   * §4.1 at the gate: an advance's new tip must reach the expected tip
   * along first parents. Every fold — the store (§8.4), the last word
   * (§6.7), the window boundary (§9.4), the result claim (§5.7) — walks
   * this chain; producers construct it correctly, and the gate makes a
   * severed line unrepresentable instead of silently truncating every
   * derived reading forever. The walk is bounded by the commit's own
   * block count: a lawful advance's segment consists of this commit's
   * blocks (identical re-minted links count toward the same budget), so
   * the check is O(commit), never O(line).
   */
  private checkAdvanceChain(
    change: HeadChange,
    expected: BlockId,
    blocks: ReadonlyMap<string, Block>,
    budget: number,
  ): void {
    let cursor: BlockId | undefined = change.tip
    for (let hops = 0; cursor !== undefined && hops <= budget; hops += 1) {
      if (cursor === expected) return
      cursor = blocks.get(cursor)?.parents[0]
    }
    throw fault("head_advance_disconnected", { head: change.name, tip: change.tip, expected })
  }

  private applyHeadChange(
    change: HeadChange,
    blocks: ReadonlyMap<string, Block>,
    heads: ReadonlyMap<string, HeadState>,
    commitBlocks: number,
  ): HeadState {
    if (!isLawfulEpoch(change.epoch)) throw fault("head_epoch_invalid", { epoch: change.epoch }) // §6.2
    if (!blocks.has(change.tip)) throw fault("head_tip_unknown", { head: change.name, tip: change.tip })
    for (const queued of change.enqueued) {
      if (!blocks.has(queued)) {
        throw fault("head_enqueue_dangling", { head: change.name, block: queued }) // §6.5
      }
    }
    const current = heads.get(change.name)
    if (change.expect === null) {
      if (current !== undefined) {
        throw fault("head_name_reused", { head: change.name }) // §6.6: never reused, even after close
      }
      if (change.dequeued !== 0) throw fault("head_dequeue_invalid", { head: change.name, dequeued: change.dequeued })
      // §6.1: the persisted value is immutable past construction —
      // frozen, so record-side immutability is enforced, not convention.
      return Object.freeze({ name: change.name, tip: change.tip, epoch: change.epoch, status: change.status, inputQueue: Object.freeze([...change.enqueued]) })
    }
    if (current === undefined || current.tip !== change.expect.tip || current.epoch !== change.expect.epoch) {
      throw fault(HEAD_FENCE_LOST, {
        head: change.name,
        expected: change.expect,
        observed: current === undefined ? null : { tip: current.tip, epoch: current.epoch },
      }) // §6.3: a mismatch applies nothing
    }
    if (current.status === "closed") {
      throw fault(HEAD_CLOSED, { head: change.name }) // §6.6/§6.7: no advance, arrival or reopen past close — the name never returns
    }
    if (change.dequeued < 0 || change.dequeued > current.inputQueue.length) {
      throw fault("head_dequeue_invalid", { head: change.name, dequeued: change.dequeued })
    }
    this.checkAdvanceChain(change, change.expect.tip, blocks, commitBlocks) // §4.1: the line never severs
    return Object.freeze({
      name: change.name,
      tip: change.tip,
      epoch: change.epoch,
      status: change.status,
      inputQueue: Object.freeze([...current.inputQueue.slice(change.dequeued), ...change.enqueued]),
    })
  }
}
