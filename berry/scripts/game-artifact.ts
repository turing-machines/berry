import { createHash } from "node:crypto"
import { lstatSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

export type GameArtifact = Readonly<{
  id: string
  manifest: readonly Readonly<{ path: string; sha256: string; bytes: number }>[]
  files: ReadonlyMap<string, Buffer>
}>

// Serve and copy these exact bytes, never a mutable path with an earlier hash.
export const gameArtifact = (directory: string, exclude: readonly string[] = []): GameArtifact => {
  const files = new Map<string, Buffer>()
  let bytes = 0
  const visit = (relative: string): void => {
    for (const entry of readdirSync(join(directory, relative)).sort()) {
      if (exclude.includes(entry)) continue
      const path = relative ? `${relative}/${entry}` : entry
      const absolute = join(directory, path)
      const stat = lstatSync(absolute)
      if (stat.isSymbolicLink()) throw new Error(`artifact contains symbolic link: ${path}`)
      if (stat.isDirectory()) visit(path)
      else if (stat.isFile()) {
        if (files.size >= 20_000 || bytes + stat.size > 256 * 1024 * 1024) throw new Error("artifact exceeds 20,000 files or 256 MiB")
        const data = readFileSync(absolute)
        bytes += data.length
        if (bytes > 256 * 1024 * 1024) throw new Error("artifact exceeds 256 MiB")
        files.set(path, data)
      } else throw new Error(`artifact contains non-file: ${path}`)
    }
  }
  visit("")
  const manifest = [...files].map(([path, data]) => ({ path, sha256: createHash("sha256").update(data).digest("hex"), bytes: data.length }))
  return { id: createHash("sha256").update(JSON.stringify(manifest)).digest("hex"), manifest, files }
}

export const writeGameArtifact = (artifact: GameArtifact, directory: string): void => {
  for (const [path, data] of artifact.files) {
    const target = join(directory, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data)
  }
}
