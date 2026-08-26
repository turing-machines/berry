import { Bundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import { FileGraph, type FilePort } from "../world/files.ts"

/** Composition captures the seed namespace as the Bundle supplied to Machine.start. */
export class Seed {
  readonly #files: FilePort

  constructor(files: FilePort) {
    this.#files = files
  }

  bundle(): Bundle {
    const memory = Memory.volatile()
    const root = new FileGraph(memory).capture(this.#files.read("."), "world")
    return Bundle.capture(memory, [root])
  }
}
