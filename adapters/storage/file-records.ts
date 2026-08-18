import { randomUUID } from "node:crypto"
import { mkdir, open, readFile, realpath, truncate, unlink, writeFile } from "node:fs/promises"
import type { FileHandle } from "node:fs/promises"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import type { Fault } from "../../core/fault.ts"
import { fault } from "../../core/fault.ts"
import { blockIdFromText, CODEC } from "../../core/codec.ts"
import { Block as BlockClass, blockEnvelope } from "../../core/block.ts"
import { headNameFrom } from "../../core/names.ts"
import type { HeadChange, RecordCommit } from "../../core/store-model.ts"
import { StoreModel } from "../../core/store-model.ts"
import type { RecordSnapshot, RecordStore } from "../../ports/record-store.ts"
import type { BlobStore } from "../../ports/blob-store.ts"
import { errnoCode } from "./file-blobs.ts"
import { gatherBlobSizes } from "./memory-records.ts"

/**
 * FileRecords (§5): an append-only NDJSON log of commits; the StoreModel
 * fold replays it on open, so every derived index is rebuilt from the
 * canonical records and applied changes alone (§5.8). A torn final line is
 * an unfinished commit: ignored at replay and truncated before the append
 * handle opens, so the next acked commit can never merge onto the torn
 * tail; corruption inside the durable prefix is a storage fault. Log format and locking are private adapter detail (§5.10):
 * one process owns a directory through an adapter-private lock file naming
 * this process and this resolved path — a byte-for-byte fork carries only
 * a stale foreign claim and takes ownership cleanly, while a second
 * process on the live directory is refused before it can interleave the
 * log. A write failure poisons the instance: once bytes may have touched
 * the log while the memory model cannot vouch for them, only a reopen
 * replay is the truth — an optimistic retry would append a second commit
 * under the same fence and corrupt the log forever.
 */
export class FileRecords implements RecordStore {
  readonly line: string
  private model: StoreModel
  private readonly log: FileHandle
  private readonly blobs: BlobStore
  private readonly lockPath: string
  private broken: Fault | undefined
  private queue: Promise<void> = Promise.resolve()

  private constructor(line: string, model: StoreModel, log: FileHandle, blobs: BlobStore, lockPath: string) {
    this.line = line
    this.model = model
    this.log = log
    this.blobs = blobs
    this.lockPath = lockPath
  }

  static async open(dir: string, blobs: BlobStore): Promise<FileRecords> {
    await mkdir(dir, { recursive: true })
    const lockPath = await acquireLock(dir)
    try {
      return await FileRecords.openLocked(dir, blobs, lockPath)
    } catch (error) {
      // Acquire/release symmetry: a failed open releases its claim, or
      // the next open in this very process would answer storage_locked
      // and mask the true fault behind its own residue.
      await unlink(lockPath).catch(() => undefined)
      throw error
    }
  }

  private static async openLocked(dir: string, blobs: BlobStore, lockPath: string): Promise<FileRecords> {
    // §5.13: the line file names the store's LIFE — minted once when
    // the directory is born, read back on every reopen, wiped with it.
    // Content-derived ids cannot serve here: two fresh boots of one
    // seed are byte-identical, and a glass scoping its memory to such
    // an id would survive the very reset it must not.
    const linePath = join(dir, "line")
    let line = (await readFile(linePath, "utf8").catch(absentAs(""))).trim()
    if (line === "") {
      line = randomUUID()
      await writeFile(linePath, `${line}\n`, "utf8")
    }
    const path = join(dir, "log.ndjson")
    const raw = await readFile(path).catch(absentAs(Buffer.alloc(0)))
    // JSON escapes every control character, so the only newline bytes in
    // the log are the line terminators: the durable prefix ends at the
    // last one, and everything after it is a commit that never finished —
    // dropped from replay AND truncated off the file, because an append
    // handle opened over a torn tail would merge the next acked commit
    // into it and brick every later open.
    const durable = raw.lastIndexOf(0x0a) + 1
    if (durable < raw.length) await truncate(path, durable)
    let model = StoreModel.empty()
    const lines = raw.subarray(0, durable).toString("utf8").split("\n")
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? ""
      if (line.length === 0) continue
      let parsed: JsonValue
      try {
        parsed = JSON.parse(line) as JsonValue
      } catch {
        throw fault("storage_corrupt", { line: i })
      }
      const commit = decodeCommitLine(parsed, i)
      model = model.apply(commit, await gatherBlobSizes(commit.blocks, blobs))
    }
    const log = await open(path, "a")
    return new FileRecords(line, model, log, blobs, lockPath)
  }

  async close(): Promise<void> {
    await this.log.close()
    await unlink(this.lockPath).catch(() => undefined)
  }

  async snapshot(): Promise<RecordSnapshot> {
    return this.model
  }

  commit(change: RecordCommit): Promise<void> {
    const turn = this.queue.then(async () => {
      if (this.broken !== undefined) throw fault(this.broken.code, this.broken.detail)
      const sizes = await gatherBlobSizes(change.blocks, this.blobs)
      const next = this.model.apply(change, sizes) // validate before any byte lands
      try {
        await this.log.appendFile(encodeCommitLine(change), "utf8")
        await this.log.datasync()
      } catch (error) {
        // §5.1: the commit's bytes may or may not have reached the log —
        // the memory model can no longer vouch for the disk. Poisoned,
        // not retried: a reopen replays the one truth.
        this.broken = fault("storage_failed", {
          cause: errnoCode(error),
          hint: "the log write failed; reopen the store — the replay is the truth",
        }).fault
        throw fault(this.broken.code, this.broken.detail)
      }
      this.model = next
    })
    this.queue = turn.catch(() => undefined)
    return turn
  }
}

/** Absence is ENOENT and nothing else (§5.3): a transient EIO/EACCES
 * once read as "missing" would mint a fresh line id — a store-identity
 * change the glass scopes its whole memory to (§5.13) — or replay an
 * EMPTY model over a populated log and then append onto it. Any other
 * error is a storage fault, distinct from missing, exactly as the
 * blob adapter rules. */
const absentAs =
  <T>(fallback: T) =>
  (error: unknown): T => {
    if (errnoCode(error) === "ENOENT") return fallback
    throw fault("storage_failed", { cause: errnoCode(error), hint: "the records read failed; absence is ENOENT and nothing else — fix the filesystem and reopen" })
  }

/**
 * §5.10: the adapter-private ownership claim. The lock names this
 * process and this resolved directory; a claim naming another directory
 * is a fork's carried junk and a claim naming a dead process is a
 * crash's residue — both are taken over. Only a live process on this
 * very directory refuses.
 */
const acquireLock = async (dir: string): Promise<string> => {
  const path = join(dir, "lock")
  const resolved = await realpath(dir)
  const claim = JSON.stringify({ pid: process.pid, dir: resolved })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(path, claim, { flag: "wx", flush: true })
      return path
    } catch {
      const held = await readFile(path, "utf8").catch(absentAs(""))
      if (!lockIsStale(held, resolved)) {
        // §5.10: layout stays private — the refusal names the live
        // owner's pid, never the resolved path or the raw claim bytes.
        throw fault("storage_locked", {
          pid: (JSON.parse(held) as { pid: number }).pid,
          hint: "another process owns this records directory; stop it, or copy the directory and open the copy",
        })
      }
      await unlink(path).catch(() => undefined)
    }
  }
  throw fault("storage_locked", { hint: "another process keeps reclaiming this records directory; stop it, or copy the directory and open the copy" })
}

const lockIsStale = (held: string, resolved: string): boolean => {
  try {
    const parsed = JSON.parse(held) as { pid?: number; dir?: string }
    if (parsed.dir !== resolved || typeof parsed.pid !== "number") return true
    process.kill(parsed.pid, 0) // throws when no such process
    return false
  } catch {
    return true
  }
}

// The log line rides the ONE canonical serializer (§2.4) — the same
// text form bundles use, so no second framing of durable bytes exists;
// the reader stays plain JSON, so every earlier line replays unchanged.
const encodeCommitLine = (commit: RecordCommit): string =>
  CODEC.text({
    blocks: commit.blocks.map(blockEnvelope),
    headChanges: commit.headChanges as unknown as JsonValue,
  }) + "\n"

const decodeCommitLine = (value: JsonValue, line: number): RecordCommit => {
  if (!isJsonObject(value) || !Array.isArray(value["blocks"]) || !Array.isArray(value["headChanges"])) {
    throw fault("storage_corrupt", { line })
  }
  const blocks = value["blocks"].map((b) => BlockClass.verify(b as JsonValue))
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
  return { blocks, headChanges }
}
