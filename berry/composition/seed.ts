import { Bundle } from "../memory/bundle.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { FileGraph, type FilePort } from "../world/files.ts"

/** Composition captures the seed namespace as the Bundle supplied to Machine.start. */
export class Seed {
  readonly #files: FilePort

  constructor(files: FilePort) {
    this.#files = files
  }

  export(): Bundle {
    const memory = volatileMemory()
    const root = new FileGraph(memory).read(this.#files.read("."), "world")
    return Bundle.export(memory, [root])
  }
}
