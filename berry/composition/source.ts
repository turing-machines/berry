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
        const sourcePath = relative(directory, path).split(sep).join("/")
        if (sourcePath.includes("#")) throw new Error(`${path}: # separates a source path from its definition name`)
        for (const descriptor of parseSourceBlock(readFileSync(path, "utf8"), path)) {
          const symbol = `${sourcePath}#${descriptor.name}`
          if (descriptors.has(symbol)) throw new Error(`${path}: duplicate context descriptor name ${descriptor.name}`)
          descriptors.set(symbol, Object.freeze({ ...descriptor, sourcePath }))
        }
      } else if (!entry.isFile() || !/\.(ts|js|html)$/.test(entry.name)) throw new Error(`${path}: source containers must be directories, .md definitions or .ts/.js Computer programs with .html assets`)
    }
  }
  visit(directory)
  return descriptors
}
