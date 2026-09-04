import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSource } from "../compiler/compile.ts"
import { link } from "../compiler/link.ts"
import type { SourceSet } from "../compiler/source-format.ts"
import { exportBundle, type Bundle } from "../memory/bundle.ts"

/** Compile operating source, link its ContextDescriptor graph, and export the closed Bundle. */
export const compileSeed = (source: SourceSet, root: string): Bundle => {
  const memory = volatileMemory()
  const rootAddress = link(memory, compileSource(source, root))
  return exportBundle(memory, rootAddress)
}
