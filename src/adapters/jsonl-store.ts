import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

import type { Block } from '../core/block.ts'
import type { BlockStore } from '../core/ports.ts'

/** The tape on disk: one JSONL file, one line per block, append-only. */
export class JsonlStore implements BlockStore {
  readonly file: string

  constructor(file: string) {
    this.file = file
  }

  load(): Block[] {
    if (!existsSync(this.file)) return []
    const lines = readFileSync(this.file, 'utf8').split('\n')
    const blocks: Block[] = []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim()
      if (!line) continue
      try {
        blocks.push(JSON.parse(line) as Block)
      } catch {
        // A torn FINAL line is a crash mid-append: the block never fully
        // existed — drop it and truncate, so the next append starts clean.
        // A torn interior line is corruption, and corruption must not load.
        if (lines.slice(i + 1).some((l) => l.trim()))
          throw new Error(`tape corrupt: unreadable line ${i + 1} is not the last`)
        writeFileSync(this.file, lines.slice(0, i).join('\n') + (i ? '\n' : ''))
        break
      }
    }
    return blocks
  }

  save(block: Block): void {
    appendFileSync(this.file, JSON.stringify(block) + '\n')
  }
}
