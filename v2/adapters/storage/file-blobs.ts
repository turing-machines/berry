import { link, mkdir, open, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import { blobId, createBlobId, type BlobId } from '../../core/block.ts'
import { copyBytes, type Bytes } from '../../core/codec.ts'
import { invariant } from '../../core/fault.ts'
import type { BlobStore } from '../../ports/blob-store.ts'

export class FileBlobs implements BlobStore {
  readonly root: string

  constructor(root: string) {
    this.root = root
  }

  async put(source: Bytes): Promise<BlobId> {
    const bytes = copyBytes(source)
    const id = createBlobId(bytes)
    const file = this.path(id)
    await mkdir(this.root, { recursive: true })

    try {
      const prior = await readFile(file)
      invariant(Buffer.compare(prior, bytes) === 0, 'blob_collision')
      return id
    } catch (error) {
      if (!missing(error)) throw error
    }

    const temporary = join(this.root, `.tmp-${randomUUID()}`)
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }

    try {
      await link(temporary, file)
    } catch (error) {
      if (!exists(error)) throw error
      const prior = await readFile(file)
      invariant(Buffer.compare(prior, bytes) === 0, 'blob_collision')
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
    return id
  }

  async get(id: BlobId): Promise<Bytes | undefined> {
    blobId(id)
    try {
      const bytes = copyBytes(await readFile(this.path(id)))
      invariant(createBlobId(bytes) === id, 'blob_hash_mismatch')
      return bytes
    } catch (error) {
      if (missing(error)) return undefined
      throw error
    }
  }

  private path(id: BlobId): string {
    blobId(id)
    return join(this.root, id.slice('blob:v1:'.length))
  }
}

function missing(error: unknown): boolean {
  return isCode(error, 'ENOENT')
}

function exists(error: unknown): boolean {
  return isCode(error, 'EEXIST')
}

function isCode(error: unknown, code: string): boolean {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === code
}
