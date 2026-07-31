import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

import type { Hash } from '../core/block.ts'
import type { RefStore } from '../core/ports.ts'

/** The ref table as one JSON file beside the tape, written atomically. */
export class FsRefStore implements RefStore {
  readonly file: string

  constructor(file: string) {
    this.file = file
  }

  load(): Record<string, Hash> {
    if (!existsSync(this.file)) return {}
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, Hash>
    } catch {
      return {}
    }
  }

  save(refs: Record<string, Hash>): void {
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(refs, null, 2) + '\n')
    renameSync(tmp, this.file)
  }
}
