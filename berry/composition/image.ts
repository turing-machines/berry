import type { FileSystem } from "../adapters/file-system.ts"
import { Bundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"

/** Composition turns one external tree into the Bundle supplied to Machine.start. */
export class Image {
  readonly #files: FileSystem

  constructor(files: FileSystem) {
    this.#files = files
  }

  from(path: string): Bundle {
    const memory = Memory.volatile()
    const root = this.#files.capture(path, memory)
    return Bundle.capture(memory, [root])
  }
}
