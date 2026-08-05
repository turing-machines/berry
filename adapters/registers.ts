import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

import type { Registers, RegisterStore } from '../core/ports.ts'

/** The register file as one JSON file beside the tape, written atomically. */
export class FsRegisterStore implements RegisterStore {
  readonly file: string

  constructor(file: string) {
    this.file = file
  }

  load(): Registers {
    if (!existsSync(this.file)) return { heads: {} }
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Registers
      const table = (v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : undefined
      return {
        heads: raw.heads ?? {},
        ...(table(raw.coverage) ? { coverage: table(raw.coverage) } : {}),
        ...(table(raw.leash) ? { leash: table(raw.leash) } : {}),
      }
    } catch {
      return { heads: {} }
    }
  }

  save(regs: Registers): void {
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(regs, null, 2) + '\n')
    renameSync(tmp, this.file)
  }
}
