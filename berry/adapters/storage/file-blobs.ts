import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { BlobId, Bytes } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

/**
 * FileBlobs (§5): content-addressed files, written whole to a temporary
 * name and renamed into place, so a reader never observes partial bytes.
 * Layout and atomic-replacement strategy are private adapter detail.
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
    return readFile(this.path(id)).then(
      (bytes) => new Uint8Array(bytes),
      () => undefined,
    )
  }
}
