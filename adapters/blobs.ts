import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { BlobStore } from '../core/ports.ts'

/**
 * Blobs on disk, content-addressed by the sha256 of their raw bytes — one
 * file per blob, deduplicated for free, living beside the tape file.
 */
export class FsBlobStore implements BlobStore {
  readonly dir: string

  constructor(dir: string) {
    this.dir = dir
  }

  save(data: string): { blob: string; size: number } {
    const bytes = Buffer.from(data, 'base64')
    const blob = createHash('sha256').update(bytes).digest('hex')
    const file = join(this.dir, blob)
    if (!existsSync(file)) {
      mkdirSync(this.dir, { recursive: true })
      writeFileSync(file, bytes)
    }
    return { blob, size: bytes.length }
  }

  load(blob: string): string | undefined {
    const file = join(this.dir, blob)
    if (!/^[0-9a-f]{64}$/.test(blob) || !existsSync(file)) return undefined
    const bytes = readFileSync(file)
    // Content-addressed means verified: a blob that no longer hashes to its
    // name must fail loudly, not serve silently corrupted bytes.
    if (createHash('sha256').update(bytes).digest('hex') !== blob)
      throw new Error(`blob ${blob} is corrupt — its bytes no longer match their hash`)
    return bytes.toString('base64')
  }
}
