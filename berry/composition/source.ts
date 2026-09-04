import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parseSource, type ContextDescriptorSource, type SourceSet } from "../compiler/source-format.ts"

/** Read one source definition per Markdown container; file names have no semantics. */
export const readSource = (directory: string): SourceSet => {
  const descriptors = new Map<string, ContextDescriptorSource>()
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        const descriptor = parseSource(readFileSync(path, "utf8"), path)
        if (descriptors.has(descriptor.name)) throw new Error(`${path}: duplicate context descriptor name ${descriptor.name}`)
        descriptors.set(descriptor.name, descriptor)
      } else throw new Error(`${path}: source containers must be directories or .md files`)
    }
  }
  visit(directory)
  return descriptors
}
