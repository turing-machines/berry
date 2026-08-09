import { mkdir, open, readFile } from "node:fs/promises"
import type { FileHandle } from "node:fs/promises"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { fault } from "../../core/fault.ts"
import { type BlockId, blockIdFromText } from "../../core/codec.ts"
import { type HeadName, type RefName, blockTypeFrom, headNameFrom } from "../../core/names.ts"
import { type Block, decodeProvenance } from "../../core/block.ts"
import type { HeadState } from "../../core/head.ts"
import type { RefState } from "../../core/ref.ts"
import type { HeadChange, RecordCommit, RecordSnapshot, RecordStore } from "../../ports/record-store.ts"
import { StorageState } from "./state.ts"

/**
 * FileRecords (§3): an append-only commit log. Each line is one atomic
 * commit; a torn trailing line is the crash boundary and is discarded on
 * open. Derived state is rebuilt by replaying the log through the same
 * storage-law engine (law 10). The log format is a private adapter detail.
 */
const LOG_FILE = "records.jsonl"

const decodeBlockLine = (value: JsonValue): Block => {
  if (!isJsonObject(value) || typeof value["id"] !== "string" || typeof value["type"] !== "string") {
    throw fault("store_log_corrupt", { expected: "block record", observed: typeof value })
  }
  const parents = value["parents"]
  if (!Array.isArray(parents)) {
    throw fault("store_log_corrupt", { expected: "parents array", observed: typeof parents })
  }
  return {
    id: blockIdFromText(value["id"]),
    type: blockTypeFrom(value["type"]),
    payload: value["payload"] as JsonValue,
    provenance: decodeProvenance(value["provenance"] as JsonValue),
    parents: parents.map((p) => blockIdFromText(String(p))),
  }
}

const decodeHeadState = (value: JsonValue): HeadState => {
  if (
    !isJsonObject(value) ||
    typeof value["name"] !== "string" ||
    typeof value["tip"] !== "string" ||
    typeof value["epoch"] !== "number" ||
    (value["status"] !== "open" && value["status"] !== "closed") ||
    !Array.isArray(value["inputQueue"])
  ) {
    throw fault("store_log_corrupt", { expected: "HeadState", observed: typeof value })
  }
  return {
    name: headNameFrom(value["name"]),
    tip: blockIdFromText(value["tip"]),
    epoch: value["epoch"],
    status: value["status"],
    inputQueue: value["inputQueue"].map((b) => blockIdFromText(String(b))),
  }
}

const decodeHeadChange = (value: JsonValue): HeadChange => {
  if (!isJsonObject(value) || typeof value["kind"] !== "string") {
    throw fault("store_log_corrupt", { expected: "HeadChange", observed: typeof value })
  }
  switch (value["kind"]) {
    case "create":
      return { kind: "create", state: decodeHeadState(value["state"] as JsonValue) }
    case "advance":
      return {
        kind: "advance",
        name: headNameFrom(String(value["name"])),
        expectedTip: blockIdFromText(String(value["expectedTip"])),
        expectedEpoch: Number(value["expectedEpoch"]),
        nextTip: blockIdFromText(String(value["nextTip"])),
        dequeueCount: Number(value["dequeueCount"]),
        ...(value["close"] === true ? { close: true as const } : {}),
      }
    case "enqueue": {
      const blocks = value["blocks"]
      if (!Array.isArray(blocks)) throw fault("store_log_corrupt", { expected: "blocks array" })
      return {
        kind: "enqueue",
        name: headNameFrom(String(value["name"])),
        blocks: blocks.map((b) => blockIdFromText(String(b))),
      }
    }
    case "interrupt":
      return {
        kind: "interrupt",
        name: headNameFrom(String(value["name"])),
        ...(typeof value["cause"] === "string" ? { cause: blockIdFromText(value["cause"]) } : {}),
      }
    case "close":
      return {
        kind: "close",
        name: headNameFrom(String(value["name"])),
        expectedEpoch: Number(value["expectedEpoch"]),
      }
    default:
      throw fault("store_log_corrupt", { expected: "HeadChange kind", observed: value["kind"] })
  }
}

const decodeCommitLine = (line: string): RecordCommit => {
  let parsed: JsonValue
  try {
    parsed = JSON.parse(line) as JsonValue
  } catch {
    throw fault("store_log_corrupt", { expected: "JSON commit line" })
  }
  if (!isJsonObject(parsed) || !Array.isArray(parsed["blocks"]) || !Array.isArray(parsed["applyRefs"]) || !Array.isArray(parsed["headChanges"])) {
    throw fault("store_log_corrupt", { expected: "{ blocks, applyRefs, headChanges }" })
  }
  return {
    blocks: parsed["blocks"].map(decodeBlockLine),
    applyRefs: parsed["applyRefs"].map((r) => blockIdFromText(String(r))),
    headChanges: parsed["headChanges"].map(decodeHeadChange),
  }
}

const encodeCommitLine = (change: RecordCommit): string =>
  JSON.stringify({
    blocks: change.blocks.map((b) => ({
      id: b.id,
      type: b.type,
      payload: b.payload,
      provenance: b.provenance,
      parents: b.parents,
    })),
    applyRefs: change.applyRefs,
    headChanges: change.headChanges,
  }) + "\n"

export class FileRecords implements RecordStore {
  private readonly state = new StorageState()
  private queue: Promise<void> = Promise.resolve()
  private readonly handle: FileHandle

  private constructor(handle: FileHandle) {
    this.handle = handle
  }

  static async open(dir: string): Promise<FileRecords> {
    await mkdir(dir, { recursive: true })
    const path = join(dir, LOG_FILE)
    let existing = ""
    try {
      existing = await readFile(path, "utf8")
    } catch {
      existing = ""
    }
    const handle = await open(path, "a")
    const store = new FileRecords(handle)
    for (const line of existing.split("\n")) {
      if (line === "") continue
      let change: RecordCommit
      try {
        change = decodeCommitLine(line)
      } catch {
        // A torn trailing line is the crash boundary; anything after it is
        // unreachable because appends are sequential.
        break
      }
      const delta = await store.state.prepare(change)
      store.state.apply(delta)
    }
    return store
  }

  async close(): Promise<void> {
    await this.handle.close()
  }

  async snapshot(): Promise<RecordSnapshot> {
    return this.state.snapshotNow()
  }

  async getBlock(at: RecordSnapshot, id: BlockId): Promise<Block | undefined> {
    return this.state.getBlockAt(at, id)
  }

  async getRef(at: RecordSnapshot, name: RefName): Promise<RefState | undefined> {
    return this.state.getRefAt(at, name)
  }

  async getHead(at: RecordSnapshot, name: HeadName): Promise<HeadState | undefined> {
    return this.state.getHeadAt(at, name)
  }

  async *listHeads(at: RecordSnapshot): AsyncIterable<HeadState> {
    for (const state of this.state.listHeadsAt(at)) yield state
  }

  commit(change: RecordCommit): Promise<void> {
    const run = this.queue.then(async () => {
      // Validate first: an invalid commit must not reach the durable log.
      const delta = await this.state.prepare(change)
      await this.handle.write(encodeCommitLine(change))
      await this.handle.datasync()
      this.state.apply(delta)
    })
    this.queue = run.catch(() => undefined)
    return run
  }
}
