import { mkdir, open, readFile } from "node:fs/promises"
import type { FileHandle } from "node:fs/promises"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { fault } from "../../core/fault.ts"
import type { BlockId } from "../../core/codec.ts"
import { blockIdFromText } from "../../core/codec.ts"
import type { Block } from "../../core/block.ts"
import { Block as BlockClass } from "../../core/block.ts"
import type { HeadName, RefName } from "../../core/names.ts"
import { headNameFrom } from "../../core/names.ts"
import type { HeadState } from "../../core/head.ts"
import type { RefState } from "../../core/ref.ts"
import type { HeadChange, RecordCommit } from "../../core/store-model.ts"
import { StoreModel } from "../../core/store-model.ts"
import type { RecordSnapshot, RecordStore } from "../../ports/record-store.ts"
import type { BlobStore } from "../../ports/blob-store.ts"
import { gatherBlobSizes } from "./memory-records.ts"

/**
 * FileRecords (§5): an append-only NDJSON log of commits; the StoreModel
 * fold replays it on open, so every derived index is rebuilt from the
 * canonical records and applied changes alone (§5.8). A torn final line is
 * an unfinished commit and is ignored; corruption earlier in the log is a
 * storage fault. Log format and locking are private adapter detail (§5.10).
 */
export class FileRecords implements RecordStore {
  private model: StoreModel
  private readonly log: FileHandle
  private readonly blobs: BlobStore
  private queue: Promise<void> = Promise.resolve()

  private constructor(model: StoreModel, log: FileHandle, blobs: BlobStore) {
    this.model = model
    this.log = log
    this.blobs = blobs
  }

  static async open(dir: string, blobs: BlobStore): Promise<FileRecords> {
    await mkdir(dir, { recursive: true })
    const path = join(dir, "log.ndjson")
    const text = await readFile(path, "utf8").catch(() => "")
    let model = StoreModel.empty()
    const lines = text.split("\n")
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? ""
      if (line.length === 0) continue
      let parsed: JsonValue
      try {
        parsed = JSON.parse(line) as JsonValue
      } catch {
        if (i === lines.length - 1) break // torn final line: the commit never finished
        throw fault("storage_corrupt", { line: i })
      }
      const commit = decodeCommitLine(parsed, i)
      model = model.apply(commit, await gatherBlobSizes(commit.blocks, blobs))
    }
    const log = await open(path, "a")
    return new FileRecords(model, log, blobs)
  }

  async close(): Promise<void> {
    await this.log.close()
  }

  async snapshot(): Promise<RecordSnapshot> {
    return this.model
  }

  async getBlock(at: RecordSnapshot, id: BlockId): Promise<Block | undefined> {
    return at.block(id)
  }

  async getRef(at: RecordSnapshot, name: RefName): Promise<RefState | undefined> {
    return at.ref(name)
  }

  async getHead(at: RecordSnapshot, name: HeadName): Promise<HeadState | undefined> {
    return at.head(name)
  }

  async *listHeads(at: RecordSnapshot): AsyncIterable<HeadState> {
    yield* at.headsInNameOrder()
  }

  commit(change: RecordCommit): Promise<void> {
    const turn = this.queue.then(async () => {
      const sizes = await gatherBlobSizes(change.blocks, this.blobs)
      const next = this.model.apply(change, sizes) // validate before any byte lands
      await this.log.appendFile(encodeCommitLine(change), "utf8")
      await this.log.datasync()
      this.model = next
    })
    this.queue = turn.catch(() => undefined)
    return turn
  }
}

const encodeCommitLine = (commit: RecordCommit): string =>
  JSON.stringify({
    blocks: commit.blocks.map((b) => ({ id: b.id, type: b.type, payload: b.payload, provenance: b.provenance, parents: b.parents })),
    applyRefs: commit.applyRefs,
    headChanges: commit.headChanges,
  }) + "\n"

const decodeCommitLine = (value: JsonValue, line: number): RecordCommit => {
  if (!isJsonObject(value) || !Array.isArray(value["blocks"]) || !Array.isArray(value["applyRefs"]) || !Array.isArray(value["headChanges"])) {
    throw fault("storage_corrupt", { line })
  }
  const blocks = value["blocks"].map((b) => BlockClass.verify(b as JsonValue))
  const applyRefs = value["applyRefs"].map((id) => blockIdFromText(typeof id === "string" ? id : ""))
  const headChanges = value["headChanges"].map((raw): HeadChange => {
    if (!isJsonObject(raw)) throw fault("storage_corrupt", { line })
    const expect = raw["expect"]
    const status = raw["status"]
    const dequeued = raw["dequeued"]
    if (
      (status !== "open" && status !== "closed") ||
      typeof dequeued !== "number" ||
      !Array.isArray(raw["enqueued"]) ||
      typeof raw["epoch"] !== "number"
    ) {
      throw fault("storage_corrupt", { line })
    }
    let expected: HeadChange["expect"]
    if (expect === null) {
      expected = null
    } else if (isJsonObject(expect) && typeof expect["tip"] === "string" && typeof expect["epoch"] === "number") {
      expected = { tip: blockIdFromText(expect["tip"]), epoch: expect["epoch"] }
    } else {
      throw fault("storage_corrupt", { line })
    }
    return {
      name: headNameFrom(typeof raw["name"] === "string" ? raw["name"] : ""),
      expect: expected,
      tip: blockIdFromText(typeof raw["tip"] === "string" ? raw["tip"] : ""),
      epoch: raw["epoch"],
      status,
      dequeued,
      enqueued: raw["enqueued"].map((id) => blockIdFromText(typeof id === "string" ? id : "")),
    }
  })
  return { blocks, applyRefs, headChanges }
}
