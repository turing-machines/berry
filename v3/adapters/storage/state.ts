import { fault } from "../../core/fault.ts"
import type { BlockId } from "../../core/codec.ts"
import type { HeadName, RefName } from "../../core/names.ts"
import { type Block, BLOB_TYPE, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import { validateCommitTopology } from "../../core/graph.ts"
import { type AdmittedToolCall, type OkResult, decodeMessage } from "../../core/message.ts"
import { decodeBlobPayload } from "../../core/blob.ts"
import { decodeProcessId, decodeProcessPayload } from "../../core/process.ts"
import { type RefRecord, type RefState, validateRefApplication } from "../../core/ref.ts"
import {
  type HeadState,
  advanceHead,
  closeHead,
  enqueueHead,
  interruptHead,
} from "../../core/head.ts"
import type { HeadChange, RecordCommit, RecordSnapshot } from "../../ports/record-store.ts"

/**
 * The adapter-neutral storage-law engine. Every RecordStore adapter prepares
 * a commit through this one validator so all of them enforce the same laws
 * (§3 storage laws) and pass the same contract suite. Derived indexes remain
 * rebuildable from the canonical records and applied changes (law 10).
 */
type StoredBlock = Readonly<{ block: Block; commit: number }>

type RefEntry = Readonly<{ commit: number; state: RefState | null }>

type HeadEntry = Readonly<{ commit: number; state: HeadState }>

export type CommitDelta = Readonly<{
  newBlocks: readonly Block[]
  refUpdates: readonly Readonly<{ name: RefName; state: RefState | null }>[]
  appliedResults: readonly BlockId[]
  headUpdates: readonly HeadState[]
  createdHeads: readonly HeadName[]
}>

export class StorageState {
  private readonly blocks = new Map<string, StoredBlock>()
  private readonly blockOrder: BlockId[] = []
  private readonly refHistory = new Map<string, RefEntry[]>()
  private readonly headHistory = new Map<string, HeadEntry[]>()
  private readonly appliedResults = new Set<string>()
  private readonly headNamesEver = new Set<string>()
  private commitCount = 0

  get commit(): number {
    return this.commitCount
  }

  snapshotNow(): RecordSnapshot {
    return { commit: this.commitCount }
  }

  getBlockAt(at: RecordSnapshot, id: BlockId): Block | undefined {
    const stored = this.blocks.get(id)
    if (stored === undefined || stored.commit > at.commit) return undefined
    return stored.block
  }

  getRefAt(at: RecordSnapshot, name: RefName): RefState | undefined {
    const history = this.refHistory.get(name)
    if (history === undefined) return undefined
    for (let i = history.length - 1; i >= 0; i--) {
      const entry = history[i]!
      if (entry.commit <= at.commit) return entry.state ?? undefined
    }
    return undefined
  }

  getHeadAt(at: RecordSnapshot, name: HeadName): HeadState | undefined {
    const history = this.headHistory.get(name)
    if (history === undefined) return undefined
    for (let i = history.length - 1; i >= 0; i--) {
      const entry = history[i]!
      if (entry.commit <= at.commit) return entry.state
    }
    return undefined
  }

  listHeadsAt(at: RecordSnapshot): readonly HeadState[] {
    const states: HeadState[] = []
    for (const name of [...this.headHistory.keys()].sort()) {
      const state = this.getHeadAt(at, name as HeadName)
      if (state !== undefined) states.push(state)
    }
    return states
  }

  private hasBlockNow(id: BlockId): boolean {
    return this.blocks.has(id)
  }

  private getBlockNow(id: BlockId): Block | undefined {
    return this.blocks.get(id)?.block
  }

  private currentHead(name: HeadName): HeadState | undefined {
    const history = this.headHistory.get(name)
    return history === undefined ? undefined : history[history.length - 1]!.state
  }

  /**
   * Cross-record claims of known payloads (§3): a `tool_result.call` names a
   * `tool_call` on its first-parent path with no earlier result for that call
   * between them; a `process` block's first parent is the admitted call its
   * ProcessId decodes to.
   */
  private validateKnownPayload(block: Block, inCommit: ReadonlyMap<string, Block>): void {
    const lookup = (id: BlockId): Block | undefined => inCommit.get(id) ?? this.getBlockNow(id)

    if (block.type === MESSAGE_TYPE) {
      const message = decodeMessage(block.payload)
      if (message.role === "tool_result") {
        let cursor = block.parents[0]
        for (;;) {
          if (cursor === undefined) {
            throw fault("result_call_off_path", { result: block.id, call: message.call })
          }
          if (cursor === message.call) break
          const step = lookup(cursor)
          if (step === undefined) {
            throw fault("graph_parent_missing", { block: block.id, parent: cursor })
          }
          if (step.type === MESSAGE_TYPE) {
            let onPath
            try {
              onPath = decodeMessage(step.payload)
            } catch {
              onPath = undefined
            }
            if (onPath?.role === "tool_result" && onPath.call === message.call) {
              throw fault("result_duplicate_on_path", { call: message.call, earlier: step.id, later: block.id })
            }
          }
          cursor = step.parents[0]
        }
        const callBlock = lookup(message.call)
        const call = callBlock === undefined ? undefined : decodeMessage(callBlock.payload)
        if (call === undefined || call.role !== "tool_call") {
          throw fault("result_call_invalid", { result: block.id, call: message.call })
        }
      }
      return
    }
    if (block.type === BLOB_TYPE) {
      decodeBlobPayload(block.payload)
      return
    }
    if (block.type === PROCESS_TYPE) {
      const record = decodeProcessPayload(block.payload)
      const decoded = decodeProcessId(record.process)
      if (block.parents[0] !== decoded.call) {
        throw fault("process_parent_invalid", {
          block: block.id,
          expected: decoded.call,
          observed: block.parents[0] ?? null,
        })
      }
      const callBlock = lookup(decoded.call)
      const call = callBlock === undefined ? undefined : decodeMessage(callBlock.payload)
      if (call === undefined || call.role !== "tool_call" || call.targets === null) {
        throw fault("process_call_invalid", { block: block.id, call: decoded.call })
      }
      return
    }
    // Unknown types are transportable but inert (§3 graph law 9).
  }

  /** Validate one commit against current state without mutating it. */
  async prepare(change: RecordCommit): Promise<CommitDelta> {
    // 1. Blocks: canonical ids, topology, known payloads, idempotent re-admission.
    await validateCommitTopology(change.blocks, async (id) => this.hasBlockNow(id))
    const inCommit = new Map<string, Block>()
    const newBlocks: Block[] = []
    for (const block of change.blocks) {
      if (inCommit.has(block.id)) continue
      this.validateKnownPayload(block, inCommit)
      inCommit.set(block.id, block)
      if (!this.hasBlockNow(block.id)) newBlocks.push(block)
    }
    const lookup = (id: BlockId): Block | undefined => inCommit.get(id) ?? this.getBlockNow(id)
    const visible = (id: BlockId): boolean => inCommit.has(id) || this.hasBlockNow(id)

    // 2. Ref applications (§3 storage laws 6-8).
    const refUpdates: { name: RefName; state: RefState | null }[] = []
    const appliedResults: BlockId[] = []
    const namesInCommit = new Set<string>()
    for (const resultId of change.applyRefs) {
      if (this.appliedResults.has(resultId) || appliedResults.includes(resultId)) {
        throw fault("apply_ref_repeated", { result: resultId })
      }
      const resultBlock = lookup(resultId)
      if (resultBlock === undefined || resultBlock.type !== MESSAGE_TYPE) {
        throw fault("apply_ref_invalid", { result: resultId, expected: "a committed sys_ref tool_result" })
      }
      const result = decodeMessage(resultBlock.payload)
      if (result.role !== "tool_result" || result.status !== "ok") {
        throw fault("apply_ref_invalid", { result: resultId, expected: "status ok" })
      }
      const callBlock = lookup(result.call)
      if (callBlock === undefined) {
        throw fault("apply_ref_invalid", { result: resultId, missing: result.call })
      }
      const call = decodeMessage(callBlock.payload)
      if (call.role !== "tool_call" || call.targets === null) {
        throw fault("apply_ref_invalid", { result: resultId, expected: "an admitted sys_ref call" })
      }
      const record: RefRecord = validateRefApplication(call as AdmittedToolCall, result as OkResult)
      if (namesInCommit.has(record.name)) {
        throw fault("apply_ref_conflict", { name: record.name, detail: "one applied result per name per commit" })
      }
      namesInCommit.add(record.name)
      appliedResults.push(resultId)
      refUpdates.push({
        name: record.name,
        state: record.block === null ? null : { name: record.name, block: record.block, result: resultId },
      })
    }

    // 3. Head changes: one composed change per Head (§3 storage law 2).
    const headNamesInCommit = new Set<string>()
    const headUpdates: HeadState[] = []
    const createdHeads: HeadName[] = []
    for (const headChange of change.headChanges) {
      const name = headChange.kind === "create" ? headChange.state.name : headChange.name
      if (headNamesInCommit.has(name)) {
        throw fault("head_change_conflict", { head: name, detail: "one composed HeadChange per Head per commit" })
      }
      headNamesInCommit.add(name)

      switch (headChange.kind) {
        case "create": {
          if (this.headNamesEver.has(name)) {
            throw fault("head_name_used", { head: name })
          }
          if (!visible(headChange.state.tip)) {
            throw fault("head_tip_missing", { head: name, tip: headChange.state.tip })
          }
          for (const queued of headChange.state.inputQueue) {
            if (!visible(queued)) throw fault("head_enqueue_dangling", { head: name, block: queued })
          }
          createdHeads.push(headChange.state.name)
          headUpdates.push(headChange.state)
          break
        }
        case "advance": {
          const current = this.currentHead(headChange.name)
          if (current === undefined) throw fault("head_not_found", { head: name })
          if (!visible(headChange.nextTip)) {
            throw fault("head_tip_missing", { head: name, tip: headChange.nextTip })
          }
          let next = advanceHead(current, {
            expectedTip: headChange.expectedTip,
            expectedEpoch: headChange.expectedEpoch,
            nextTip: headChange.nextTip,
            dequeueCount: headChange.dequeueCount,
          })
          if (headChange.close === true) next = closeHead(next)
          headUpdates.push(next)
          break
        }
        case "enqueue": {
          const current = this.currentHead(headChange.name)
          if (current === undefined) throw fault("head_not_found", { head: name })
          let next = current
          for (const blockId of headChange.blocks) {
            if (!visible(blockId)) throw fault("head_enqueue_dangling", { head: name, block: blockId })
            next = enqueueHead(next, blockId)
          }
          headUpdates.push(next)
          break
        }
        case "interrupt": {
          const current = this.currentHead(headChange.name)
          if (current === undefined) throw fault("head_not_found", { head: name })
          let next = interruptHead(current)
          if (headChange.cause !== undefined) {
            if (!visible(headChange.cause)) throw fault("head_enqueue_dangling", { head: name, block: headChange.cause })
            next = enqueueHead(next, headChange.cause)
          }
          headUpdates.push(next)
          break
        }
        case "close": {
          const current = this.currentHead(headChange.name)
          if (current === undefined) throw fault("head_not_found", { head: name })
          if (current.epoch !== headChange.expectedEpoch) {
            throw fault("head_conflict", {
              head: name,
              expected: { epoch: headChange.expectedEpoch },
              observed: { epoch: current.epoch },
            })
          }
          headUpdates.push(closeHead(current))
          break
        }
      }
    }

    return { newBlocks, refUpdates, appliedResults, headUpdates, createdHeads }
  }

  /** Apply a prepared delta as one logical commit boundary. */
  apply(delta: CommitDelta): void {
    this.commitCount += 1
    const commit = this.commitCount
    for (const block of delta.newBlocks) {
      this.blocks.set(block.id, { block, commit })
      this.blockOrder.push(block.id)
    }
    for (const update of delta.refUpdates) {
      const history = this.refHistory.get(update.name) ?? []
      history.push({ commit, state: update.state })
      this.refHistory.set(update.name, history)
    }
    for (const resultId of delta.appliedResults) this.appliedResults.add(resultId)
    for (const name of delta.createdHeads) this.headNamesEver.add(name)
    for (const state of delta.headUpdates) {
      const history = this.headHistory.get(state.name) ?? []
      history.push({ commit, state })
      this.headHistory.set(state.name, history)
    }
  }
}
