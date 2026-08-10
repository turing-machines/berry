import { mkdir, open, readFile, rename, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { BlobId, Bytes } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { fault } from "../../core/fault.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

/** §5.10: adapter failures surface as common storage faults whose detail
 * is the errno code alone — a raw error string could carry paths and
 * layout, which stay private adapter detail. */
export const errnoCode = (error: unknown): string => {
  const code = (error as Readonly<{ code?: unknown }> | null)?.code
  return typeof code === "string" ? code : "unknown"
}

/**
 * FileBlobs (§5): content-addressed files, written whole to a temporary
 * name and renamed into place, so a reader never observes partial bytes;
 * the directory entry syncs after the rename, because §5.9 promises the
 * bytes durable before the commit referencing them — a datasync'd log
 * line naming a blob whose entry a power loss dropped is a boot brick.
 * A read re-derives the content address (§5.3) — bytes that no longer
 * hash to the requested id are a storage fault, never content. Layout
 * and atomic-replacement strategy are private adapter detail.
 */
export class FileBlobs implements BlobStore {
  private readonly dir: string

  private constructor(dir: string) {
    this.dir = dir
  }

  static async open(dir: string): Promise<FileBlobs> {
    await mkdir(dir, { recursive: true })
    return new FileBlobs(dir)
  }

  private path(id: BlobId): string {
    return join(this.dir, id.slice("sha256:".length))
  }

  async put(bytes: Bytes): Promise<BlobId> {
    const id = CODEC.blobId(bytes)
    const target = this.path(id)
    // An existing path answers the id without comparing bytes — lawful
    // because the name IS the content hash and get() re-derives it
    // (§5.3: reads re-decide identity), so a corrupt file surfaces at
    // the read, never as silently accepted divergent bytes.
    const existing = await stat(target).then(
      () => true,
      () => false,
    )
    if (!existing) {
      const tmp = `${target}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
      await writeFile(tmp, bytes, { flush: true })
      await rename(tmp, target)
      const handle = await open(this.dir, "r")
      try {
        await handle.sync() // §5.9: the entry is durable, not only the bytes
      } finally {
        await handle.close()
      }
    }
    return id
  }

  async get(id: BlobId): Promise<Bytes | undefined> {
    let raw: Buffer
    try {
      raw = await readFile(this.path(id))
    } catch (error) {
      // §5.10: only absence reads as missing — any other failure is the
      // adapter's own and surfaces as a storage fault, never as content
      // the store simply does not hold.
      if (errnoCode(error) === "ENOENT") return undefined
      throw fault("storage_failed", { cause: errnoCode(error), mend: "the blob read failed; check the blob directory's health" })
    }
    const bytes = new Uint8Array(raw)
    if (CODEC.blobId(bytes) !== id) throw fault("storage_corrupt", { blob: id })
    return bytes
  }
}
