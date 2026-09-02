import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, writeSync } from "node:fs"
import { dirname, isAbsolute, relative, resolve, sep } from "node:path"
import type { FileNode, FilePort } from "../world/files.ts"

const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0
export type FileSystemOptions = Readonly<{
  root: string
  mediaType(path: string): string
  create?: boolean
  /** The sandbox's own spellings of locations under the root — its
   * /workspace for the root, its /tmp for the workspace's temporary area —
   * each mapped to the host path it binds. The door reads every spelling
   * the computer teaches (a live model cloned into /tmp, which the sandbox
   * had bound under the root, and was refused the file it had just made). */
  spellings?: Readonly<Record<string, string>>
}>

/** Host filesystem mechanics behind one confined root. Graph normalization
 * belongs to FileGraph; this adapter can only observe and reproduce bytes. */
export class FileSystem implements FilePort {
  readonly #root: string
  readonly #mediaType: (path: string) => string
  readonly #spellings: readonly (readonly [string, string])[]

  constructor(options: FileSystemOptions) {
    const root = resolve(options.root)
    if (options.create === true) mkdirSync(root, { recursive: true })
    const stat = lstatSync(root)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("filesystem root must be one standing directory")
    this.#root = realpathSync(root)
    this.#mediaType = options.mediaType
    this.#spellings = Object.entries(options.spellings ?? {}).sort(([left], [right]) => right.length - left.length)
  }

  read(path: string): FileNode {
    try {
      return this.#read(this.#target(path))
    } catch (error) {
      if (FileSystem.#missing(error)) throw new Error(`filesystem path did not stand at this read boundary: ${path}${this.#anchor(path)}`)
      throw error
    }
  }

  /** THE ANCHOR of a missing path — the fault teaches at the point of
   * failure: the same name under a taught spelling when it stands there (a
   * live model wrote `tmp/…` for the sandbox's /tmp and guessed twice more),
   * otherwise the deepest standing ancestor and what it holds, spelled under
   * the root and never as a host path. */
  #anchor(path: string): string {
    for (const [spoken, host] of this.#spellings) {
      const bare = spoken.replace(/^\/+/, "")
      if (bare === "" || !(path === bare || path.startsWith(`${bare}/`))) continue
      const candidate = `${spoken}${path.slice(bare.length)}`
      try {
        if (existsSync(this.#target(candidate))) return `; the same name stands as ${candidate} — the sandbox's ${spoken} is the workspace's ${this.#spelled(host)}`
      } catch {
        /* the candidate escapes the root; no anchor there */
      }
    }
    let cursor: string
    try {
      cursor = this.#target(path)
    } catch {
      return ""
    }
    while (cursor !== this.#root && !existsSync(cursor)) cursor = dirname(cursor)
    let entries: string[]
    try {
      entries = readdirSync(cursor).sort(compare)
    } catch {
      return ""
    }
    const where = cursor === this.#root ? "the workspace root" : this.#spelled(cursor)
    const listed = entries.length === 0 ? "nothing" : `${entries.slice(0, 24).join(", ")}${entries.length > 24 ? `, … ${entries.length - 24} more` : ""}`
    return `; ${where} holds: ${listed}`
  }

  /** A host location under the root, spelled as the caller spells it. */
  #spelled(host: string): string {
    const resolved = resolve(host)
    return resolved === this.#root ? "." : relative(this.#root, resolved)
  }

  write(path: string, node: FileNode): void {
    this.#write(this.#target(path), node)
  }

  #read(path: string): FileNode {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) throw new Error(`symbolic links do not enter file memory: ${path}`)
    if (stat.isFile()) return { kind: "file", mediaType: this.#mediaType(path), size: stat.size, chunks: () => this.#chunks(path) }
    if (!stat.isDirectory()) throw new Error(`unsupported filesystem entry ${path}`)
    const entries = readdirSync(path, { withFileTypes: true })
      .sort((left, right) => compare(left.name, right.name))
      .map((entry) => {
        this.#segment(entry.name)
        if (!entry.isDirectory() && !entry.isFile()) throw new Error(`unsupported filesystem entry ${resolve(path, entry.name)}`)
        return { label: entry.name, node: this.#read(resolve(path, entry.name)) }
      })
    return { kind: "tree", entries }
  }

  #write(path: string, node: FileNode): void {
    if (node.kind === "file") {
      this.#parents(dirname(path))
      if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error(`refusing to replace symbolic link ${path}`)
      if (existsSync(path) && !lstatSync(path).isFile()) throw new Error(`file destination is not a file: ${path}`)
      const handle = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600)
      let size = 0
      try {
        for (const chunk of node.chunks()) {
          let at = 0
          while (at < chunk.length) at += writeSync(handle, chunk, at)
          size += chunk.length
        }
      } finally {
        closeSync(handle)
      }
      if (size !== node.size) throw new Error(`file changed while leaving graph memory: expected ${node.size} bytes, wrote ${size}`)
      return
    }
    this.#parents(path)
    if (existsSync(path)) {
      const stat = lstatSync(path)
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`tree destination is not a directory: ${path}`)
      if (readdirSync(path).length > 0) throw new Error(`tree destination must be empty: ${path}`)
    } else {
      mkdirSync(path)
    }
    for (const entry of node.entries) {
      this.#segment(entry.label)
      this.#write(resolve(path, entry.label), entry.node)
    }
  }

  #parents(path: string): void {
    if (path === this.#root) return
    const relative = path.slice(this.#root.length + 1)
    let cursor = this.#root
    for (const segment of relative.split(sep).filter((held) => held !== "")) {
      this.#segment(segment)
      cursor = resolve(cursor, segment)
      if (existsSync(cursor)) {
        const stat = lstatSync(cursor)
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`filesystem parent is not a directory: ${cursor}`)
      } else {
        mkdirSync(cursor)
      }
    }
  }

  *#chunks(path: string): Iterable<Uint8Array> {
    const handle = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      while (true) {
        const chunk = new Uint8Array(256 * 1024)
        const size = readSync(handle, chunk, 0, chunk.length, null)
        if (size === 0) return
        yield chunk.slice(0, size)
      }
    } finally {
      closeSync(handle)
    }
  }

  /** The reader is total over every spelling that names a location inside
   * the root: relative to the root, absolute under it (the caller often
   * knows the workspace by its host name), or absolute under one of the
   * sandbox's own spellings, longest first. Refusal is reserved for
   * locations outside the root. */
  #target(path: string): string {
    if (path === "") throw new Error("filesystem path must name a location under its configured root")
    const taught = this.#spellings.find(([spoken]) => path === spoken || path.startsWith(`${spoken}/`))
    const spoken = taught === undefined ? path : `${taught[1]}${path.slice(taught[0].length)}`
    const target = isAbsolute(spoken) ? resolve(spoken) : resolve(this.#root, spoken)
    if (target !== this.#root && !target.startsWith(`${this.#root}${sep}`)) {
      throw new Error(`filesystem path escapes its root: ${path}; name a location under the workspace root, relative paths resolve there`)
    }
    return target
  }

  #segment(label: string): void {
    if (label === "" || label === "." || label === ".." || label.includes("/") || label.includes("\\") || label.includes("\0")) {
      throw new Error(`filesystem label is not one segment: ${label}`)
    }
  }

  static #missing(error: unknown): boolean {
    if (typeof error !== "object" || error === null || !("code" in error)) return false
    const code = (error as Readonly<{ code?: unknown }>).code
    return code === "ENOENT" || code === "ENOTDIR"
  }
}
