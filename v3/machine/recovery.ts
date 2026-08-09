import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import { MESSAGE_TYPE, PROCESS_TYPE, createBlock } from "../core/block.ts"
import { decodeMessage } from "../core/message.ts"
import { type ProcessId, processIdFromText } from "../core/process.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { processProvenance } from "./types.ts"

/**
 * Restart recovery (§9): ProcessSession is runtime state. The initial
 * contract performs no reattachment, and an old ProcessId is never rebound —
 * every persistent session that was active at the crash receives one
 * terminal `lost` process block. Unfinished tool calls settle through the
 * per-Step debt settlement; this scan only covers sessions whose launch had
 * already settled successfully.
 */
export type RecoveryResult = Readonly<{
  /** Heads that should be scheduled: queued input or a pending continuation. */
  schedule: readonly HeadName[]
}>

export const recover = async (records: RecordStore): Promise<RecoveryResult> => {
  const snapshot = await records.snapshot()
  const schedule: HeadName[] = []

  for await (const head of records.listHeads(snapshot)) {
    if (head.status !== "open") continue

    const launched = new Map<ProcessId, BlockId>()
    const terminated = new Set<ProcessId>()
    let sawContinuation = false

    let cursor: BlockId | undefined = head.tip
    let newestChecked = false
    while (cursor !== undefined) {
      const block = await records.getBlock(snapshot, cursor)
      if (block === undefined) break
      if (block.type === MESSAGE_TYPE) {
        let message
        try {
          message = decodeMessage(block.payload)
        } catch {
          message = undefined
        }
        if (message !== undefined) {
          if (!newestChecked) {
            newestChecked = true
            // Recovery schedules an open Head whose last committed result
            // belongs to an LLM-emitted call (§12) — machine-authored seed
            // and setup pairs are not pending continuations.
            if (message.role === "tool_result") {
              const callBlock = await records.getBlock(snapshot, message.call)
              sawContinuation = callBlock !== undefined && callBlock.provenance.kind === "llm"
            }
          }
          if (message.role === "tool_result" && message.status === "ok") {
            const process = message.extension["process"]
            if (typeof process === "string") {
              try {
                launched.set(processIdFromText(process), message.call)
              } catch {
                // Not a ProcessId-shaped extension; inert.
              }
            }
          }
          if (message.role === "user") {
            // Landed process records arrive wrapped; inspect the referenced
            // block for terminal events.
            for (const part of message.parts) {
              if (part.kind !== "block") continue
              const referenced = await records.getBlock(snapshot, part.block)
              if (referenced?.type !== PROCESS_TYPE) continue
              const payload = referenced.payload
              if (isJsonObject(payload) && (payload["event"] === "exit" || payload["event"] === "lost")) {
                try {
                  terminated.add(processIdFromText(String(payload["process"])))
                } catch {
                  // Malformed process reference; inert.
                }
              }
            }
          }
        }
      } else if (block.type === PROCESS_TYPE) {
        if (!newestChecked) newestChecked = true
      }
      cursor = block.parents[0]
    }

    // Queued process blocks not yet landed also prove termination.
    for (const queued of head.inputQueue) {
      const block = await records.getBlock(snapshot, queued)
      if (block?.type !== PROCESS_TYPE) continue
      const payload = block.payload
      if (isJsonObject(payload) && (payload["event"] === "exit" || payload["event"] === "lost")) {
        try {
          terminated.add(processIdFromText(String(payload["process"])))
        } catch {
          // Malformed; inert.
        }
      }
    }

    for (const [pid, call] of launched) {
      if (terminated.has(pid)) continue
      const lost = createBlock({
        type: PROCESS_TYPE,
        payload: { process: pid, event: "lost" } as JsonValue,
        provenance: processProvenance(pid),
        parents: [call],
      })
      await records.commit({
        blocks: [lost],
        applyRefs: [],
        headChanges: [{ kind: "enqueue", name: head.name, blocks: [lost.id] }],
      })
      schedule.push(head.name)
    }

    if (head.inputQueue.length > 0 || sawContinuation) {
      schedule.push(head.name)
    }
  }

  return { schedule: [...new Set(schedule)] }
}
