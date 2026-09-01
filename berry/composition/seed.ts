import { Bundle } from "../memory/bundle.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { FileGraph, type FilePort } from "../world/files.ts"

/** Composition captures the seed namespace as the Bundle supplied to Machine.start. */
export const seedBundle = (files: FilePort): Bundle => {
  const memory = volatileMemory()
  const root = new FileGraph(memory).read(files.read("."), "world")
  return Bundle.export(memory, [root])
}
