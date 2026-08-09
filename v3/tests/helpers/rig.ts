import type { JsonValue } from "../../core/json.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import { MESSAGE_TYPE } from "../../core/block.ts"
import { decodeMessage } from "../../core/message.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import type { Computer } from "../../ports/computer.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { TextBridge } from "../../adapters/computer/text-bridge.ts"
import { WholeBridge } from "../../adapters/computer/whole-bridge.ts"
import { FilesBridge } from "../../adapters/computer/files-bridge.ts"
import { Machine } from "../../machine/machine.ts"
import type { MachineEvent } from "../../machine/types.ts"
import type { SeedContent } from "../../machine/boot.ts"
import type { Llm } from "../../ports/llm.ts"

export const MAIN = headNameFrom("main")

export const testSeed = (extra?: Partial<SeedContent>): SeedContent => ({
  identity: "You are berry-test, a language machine under test.",
  head: MAIN,
  instructions: [],
  tools: [],
  ...extra,
})

export type Rig = Readonly<{
  machine: Machine
  records: RecordStore
  blobs: MemoryBlobs
  events: MachineEvent[]
}>

export const makeRig = (
  llm: Llm,
  computer?: Computer,
  seed?: SeedContent,
  redact?: (text: string) => string,
  config?: Readonly<{ toolProcessBudgetMs?: number; retryBaseMs?: number; maxCallsPerPass?: number }>,
): Rig => {
  const records = new MemoryRecords()
  const blobs = new MemoryBlobs()
  const events: MachineEvent[] = []
  const machine = new Machine({
    records,
    blobs,
    llm,
    ...(computer !== undefined ? { computer } : {}),
    config: {
      llm: { model: { provider: "scripted", model: "test" } },
      toolStepLimit: 8,
      stopGraceMs: 500,
      bridgeFactory: (framing) =>
        framing === "whole" ? new WholeBridge() : framing === "files" || framing === "tree" ? new FilesBridge() : new TextBridge(),
      ...(redact !== undefined ? { redact } : {}),
      ...(config ?? {}),
    },
    observer: (event) => {
      events.push(event)
    },
  })
  return { machine, records, blobs, events }
}

export type PathEntry = Readonly<{
  id: BlockId
  role: string
  text: string
  payload: JsonValue
}>

/** First-parent path, oldest first, as compact role/text views. */
export const walkPath = async (records: RecordStore, tip: BlockId): Promise<readonly PathEntry[]> => {
  const snapshot = await records.snapshot()
  const entries: PathEntry[] = []
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    const block = await records.getBlock(snapshot, cursor)
    if (block === undefined) break
    let role = block.type as string
    let text = ""
    if (block.type === MESSAGE_TYPE) {
      try {
        const message = decodeMessage(block.payload)
        role = message.role
        switch (message.role) {
          case "system":
          case "user":
          case "assistant":
            text = message.parts.map((p) => (p.kind === "text" ? p.text : `[${p.kind}]`)).join("")
            break
          case "tool_call":
            text = String((block.payload as { [k: string]: JsonValue })["tool"])
            break
          case "tool_result":
            text = message.status
            break
        }
      } catch {
        role = "invalid"
      }
    }
    entries.push({ id: block.id, role, text, payload: block.payload })
    cursor = block.parents[0]
  }
  return entries.reverse()
}

export const waitFor = async (probe: () => Promise<boolean>, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await probe()) return
    if (Date.now() > deadline) throw new Error("waitFor timed out")
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}
