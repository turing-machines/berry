import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { BlobId, Bytes } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { fault } from "../../core/fault.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

/**
 * FileBlobs (§5): content-addressed files, written whole to a temporary
 * name and renamed into place, so a reader never observes partial bytes.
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
    const existing = await readFile(target).then(
      () => true,
      () => false,
    )
    if (!existing) {
      const tmp = `${target}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
      await writeFile(tmp, bytes, { flush: true })
      await rename(tmp, target)
    }
    return id
  }

  async get(id: BlobId): Promise<Bytes | undefined> {
    const bytes = await readFile(this.path(id)).then(
      (raw) => new Uint8Array(raw),
      () => undefined,
    )
    if (bytes === undefined) return undefined
    if (CODEC.blobId(bytes) !== id) throw fault("storage_corrupt", { blob: id })
    return bytes
  }
}
