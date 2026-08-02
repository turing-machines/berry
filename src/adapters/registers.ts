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
      return {
        heads: raw.heads ?? {},
        ...(typeof raw.saw === 'string' ? { saw: raw.saw } : {}),
        ...(raw.runs && typeof raw.runs === 'object' && !Array.isArray(raw.runs)
          ? { runs: raw.runs }
          : {}),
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
