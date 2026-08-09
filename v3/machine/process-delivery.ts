import type { JsonValue } from "../core/json.ts"
import { type BlockId, type Bytes } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import { type Block, PROCESS_TYPE, createBlock } from "../core/block.ts"
import type { MessagePart } from "../core/message.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { ProcessFrame } from "../ports/process-bridge.ts"
import type { SessionEnd, SessionSink } from "./process-session.ts"
import { processProvenance } from "./types.ts"

/**
 * HOW A PROCESS FRAME BECOMES A RECORD.
 *
 * A running program speaks in frames — a line of stdout, a JSON value, a
 * whole artifact of bytes — and each one has to become a block before
 * anyone can read it. This hides that translation, and only that: what a
 * frame turns into, and which door the block goes out of.
 *
 * THE LAWS:
 * - Text passes the composition redactor before it becomes durable (§10);
 *   byte frames land EXACT and scrub at egress projections instead, since
 *   scrubbing bytes would corrupt the artifact they are.
 * - Oversize text becomes a blob rather than an unbounded inline part: a
 *   window is a budget, and one runaway line must not own it.
 * - Byte artifacts wear the type their LAUNCH declared (§7). The sink
 *   never sniffs content — the type system is the declaration.
 * - The ORIGINAL frame kind rides along to the caller: by the time a part
 *   is written it is already a blob reference, and a result must still be
 *   able to tell a byte frame from a line of text.
 *
 * TWO DELIVERIES, ONE TRANSLATION. A call-scoped run records its frames
 * and hands them back as the call's own parts; a detached one commits each
 * frame on its own and WAKES the Head. That difference is the caller's to
 * choose — a session can be flipped from one to the other mid-run, which
 * is exactly what a budget-detach does — so it must not be two
 * translations that can drift apart.
 */
export type DeliveryDeps = Readonly<{
  records: RecordStore
  storeBlob: (bytes: Bytes, mediaType: string) => Promise<Block>
  clean: (text: string) => string
  onWake: (head: HeadName) => void
}>

/** Above this many characters a text frame becomes a blob instead of an
 * inline part. */
const INLINE_TEXT_LIMIT = 16_384

/** What a committed frame did, for a caller that must build result parts
 * out of them in order. A file frame carries the path its own program
 * declared — transient here; the manifest the caller mints is where paths
 * become durable. */
export type FrameCommit = (
  payload: JsonValue,
  extraParent?: Block,
  frame?: Readonly<{ kind: ProcessFrame["part"]["kind"]; path?: string }>,
) => Promise<void>

export class ProcessDelivery {
  private readonly deps: DeliveryDeps

  constructor(deps: DeliveryDeps) {
    this.deps = deps
  }

  /** The translation itself: frames in, records out through `commit`. */
  sink(pid: string, commit: FrameCommit, artifactType?: string): SessionSink {
    const toRecord = async (frame: ProcessFrame): Promise<void> => {
      let part: MessagePart
      let extra: Block | undefined
      if (frame.part.kind === "text") {
        const text = this.deps.clean(frame.part.text)
        if (text.length <= INLINE_TEXT_LIMIT) {
          part = { kind: "text", text }
        } else {
          extra = await this.deps.storeBlob(new TextEncoder().encode(text), "application/octet-stream")
          part = { kind: "block", block: extra.id }
        }
      } else if (frame.part.kind === "json") {
        part = { kind: "json", value: frame.part.value }
      } else if (frame.part.kind === "file") {
        // A named file wears the type ITS OWN program declared per file —
        // the launch boundary's agent speaking, never the sink sniffing.
        extra = await this.deps.storeBlob(frame.part.bytes, frame.part.mediaType)
        part = { kind: "block", block: extra.id }
      } else {
        extra = await this.deps.storeBlob(frame.part.bytes, artifactType ?? "application/octet-stream")
        part = { kind: "block", block: extra.id }
      }
      await commit(
        { process: pid, event: frame.stream, part: part as unknown as JsonValue },
        extra,
        { kind: frame.part.kind, ...(frame.part.kind === "file" ? { path: frame.part.path } : {}) },
      )
    }
    return {
      frame: toRecord,
      end: async (end: SessionEnd) => {
        const payload: JsonValue =
          end.kind === "exit"
            ? { process: pid, event: "exit", code: end.code, signal: end.signal }
            : { process: pid, event: "lost" }
        await commit(payload)
      },
    }
  }

  /**
   * The PERSISTENT delivery: every frame is its own commit, enqueued on
   * the Head, and the Head is woken for it. This is how a detached process
   * keeps talking to a line that already moved on — the one mechanism
   * every daemon is born from.
   */
  persistent(head: HeadName, call: BlockId, pid: string, artifactType?: string): SessionSink {
    const commit: FrameCommit = async (payload, extraParent) => {
      const parents: BlockId[] = [call]
      const blocks: Block[] = []
      if (extraParent !== undefined) {
        blocks.push(extraParent)
        parents.push(extraParent.id)
      }
      const record = createBlock({
        type: PROCESS_TYPE,
        payload,
        provenance: processProvenance(pid as never),
        parents,
      })
      blocks.push(record)
      await this.deps.records.commit({
        blocks,
        applyRefs: [],
        headChanges: [{ kind: "enqueue", name: head, blocks: [record.id] }],
      })
      this.deps.onWake(head)
    }
    return this.sink(pid, commit, artifactType)
  }
}
