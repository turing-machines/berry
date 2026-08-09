import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { randomBytes } from "node:crypto"
import type { BlobId, Bytes } from "../../core/codec.ts"
import { blobIdForBytes } from "../../core/codec.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

/**
 * FileBlobs (§3): one file per blob, named by digest hex, written through a
 * temp file and atomic rename. Re-putting identical bytes is idempotent;
 * bytes never alias a caller buffer.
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

  private pathOf(id: BlobId): string {
    return join(this.dir, id.slice("sha256:".length))
  }

  async put(bytes: Bytes): Promise<BlobId> {
    const id = blobIdForBytes(bytes)
    const path = this.pathOf(id)
    try {
      await readFile(path)
      return id
    } catch {
      // Not present yet; write below.
    }
    const temp = join(this.dir, `.tmp-${randomBytes(8).toString("hex")}`)
    await writeFile(temp, bytes)
    await rename(temp, path)
    return id
  }

  async get(id: BlobId): Promise<Bytes | undefined> {
    try {
      const buffer = await readFile(this.pathOf(id))
      return new Uint8Array(buffer)
    } catch {
      return undefined
    }
  }
}
