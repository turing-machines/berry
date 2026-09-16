import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { parseSourceBlock, type ContextDescriptorSource, type SourceSet } from "../compiler/source-format.ts"

/** Container paths resolve frontend references and disappear during compilation. */
export const readSource = (directory: string): SourceSet => {
  const descriptors = new Map<string, ContextDescriptorSource>()
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        for (const descriptor of parseSourceBlock(readFileSync(path, "utf8"), path)) {
          if (descriptors.has(descriptor.name)) throw new Error(`${path}: duplicate context descriptor name ${descriptor.name}`)
          descriptors.set(descriptor.name, Object.freeze({ ...descriptor, sourcePath: relative(directory, path).split(sep).join("/") }))
        }
      } else if (!entry.isFile() || !/\.(ts|js|html)$/.test(entry.name)) throw new Error(`${path}: source containers must be directories, .md definitions or .ts/.js Computer programs with .html assets`)
    }
  }
  visit(directory)
  return descriptors
}
