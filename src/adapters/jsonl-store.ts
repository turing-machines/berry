import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'

import type { Block } from '../core/block.ts'
import type { BlockStore } from '../core/ports.ts'
import { ADDRESS_ID } from './sha256.ts'

/**
 * The tape on disk: one JSONL file — a header line declaring the container
 * format and its address function, then one line per block, append-only. The
 * header is what lets a foreign reader verify a tape at all (docs/block.md);
 * a file that does not declare this exact format does not load.
 */
const HEADER = { berry: 1, address: ADDRESS_ID }

export class JsonlStore implements BlockStore {
  readonly file: string

  constructor(file: string) {
    this.file = file
  }

  load(): Block[] {
    if (!existsSync(this.file)) return []
    const raw = readFileSync(this.file, 'utf8')
    const lines = raw.split('\n')
    const blocks: Block[] = []
    let seenHeader = false
    let truncated = false
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim()
      if (!line) continue
      let parsed: any
      try {
        parsed = JSON.parse(line)
      } catch {
        // A torn FINAL line is a crash mid-append: the entry never fully
        // existed — drop it and truncate, so the next append starts clean.
        // A torn interior line is corruption, and corruption must not load.
        if (lines.slice(i + 1).some((l) => l.trim()))
          throw new Error(`tape corrupt: unreadable line ${i + 1} is not the last`)
        writeFileSync(this.file, lines.slice(0, i).join('\n') + (i ? '\n' : ''))
        truncated = true
        break
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error(`tape corrupt: line ${i + 1} is not a block`)
      if (!seenHeader) {
        // The first line is the container's self-description, never a block.
        if (parsed.berry !== HEADER.berry || parsed.address !== HEADER.address)
          throw new Error(
            `tape container is not berry format ${HEADER.berry} (${HEADER.address}) — an older or foreign tape does not load`,
          )
        seenHeader = true
        continue
      }
      // Annotations are storage metadata, never block content (docs/block.md
      // §7): a loader hands the machine exactly the five fields.
      const { hash, type, payload, by, parents } = parsed
      blocks.push({ hash, type, payload, by, parents })
    }
    // A crash can eat the final newline while the line's JSON survived: heal
    // it now, or the next append would glue two blocks onto one line — and a
    // later load would truncate them both as one torn tail.
    if (!truncated && raw.length > 0 && !raw.endsWith('\n')) appendFileSync(this.file, '\n')
    return blocks
  }

  save(block: Block): void {
    if (!existsSync(this.file) || statSync(this.file).size === 0)
      appendFileSync(this.file, JSON.stringify(HEADER) + '\n')
    appendFileSync(this.file, JSON.stringify(block) + '\n')
  }
}
