import { compareText } from "../../utils/text.ts"
import { closeSync, constants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeSync } from "node:fs"
import { dirname, isAbsolute, relative, resolve, sep, join, parse } from "node:path"
import type { Files, FileStat, FileValue } from "../../world/files.ts"

export type FileSystemOptions = Readonly<{
  /** Where relative paths resolve: the workspace. */
  root: string
  create?: boolean
  spellings?: Readonly<Record<string, string>>
  /** The directory no path may leave; the root itself unless the host is the sandbox, when it is the host's root. */
  confinement?: string | false
}>


/** Whether path is directory itself or lies beneath it; the filesystem root has no separator to append. */
const inside = (directory: string, path: string): boolean => path === directory || path.startsWith(directory.endsWith(sep) ? directory : `${directory}${sep}`)

/** Directories the survey does not enter: the record's own, a version store, dependency trees and caches, whose churn is no act of the model's (2026-09-09: 279 pip-cache files named in one receipt with restore roads). */
const UNSURVEYED: ReadonlySet<string> = new Set([".git", "node_modules", ".tmp", ".berry", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".cache", ".venv", "venv", ".tox", ".ipynb_checkpoints"])

export class FileSystem implements Files {
  readonly #root: string
  readonly #confinement: string | false
  readonly #spellings: readonly (readonly [string, string])[]
  #temporary = 0

  constructor(options: FileSystemOptions) {
    const root = resolve(options.root)
    if (options.create === true) mkdirSync(root, { recursive: true })
    const stat = lstatSync(root)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("filesystem root must be a directory")
    this.#root = realpathSync(root)
    const confinement = options.confinement === false ? false : options.confinement === undefined ? this.#root : realpathSync(resolve(options.confinement))
    if (confinement !== false && !inside(confinement, this.#root)) throw new Error("filesystem root must lie within its confinement")
    this.#confinement = confinement
    this.#spellings = Object.freeze(Object.entries(options.spellings ?? {}).map(([spoken, host]) => {
      const target = resolve(host)
      this.#confined(target, spoken)
      return Object.freeze([spoken.replace(/\/+$/, ""), target] as const)
    }).sort(([left], [right]) => right.length - left.length))
  }

  read(path: string): FileValue | undefined {
    const target = this.#target(path)
    try { return this.#read(target, path) } catch (error) {
      if (FileSystem.#missing(error)) return undefined
      throw error
    }
  }

  write(path: string, value: FileValue): void {
    const target = this.#target(path)
    const parent = dirname(target)
    this.#parents(parent, path)
    const standing = existsSync(target) ? lstatSync(target) : undefined
    if (standing?.isSymbolicLink() === true) throw new Error(`filesystem destination is a symbolic link: ${path}`)
    if (value.kind === "file") {
      if (standing !== undefined && !standing.isFile()) throw new Error(`filesystem destination is not a file: ${path}`)
      const temporary = this.#temporaryPath(parent)
      try {
        this.#writeFile(temporary, value)
        renameSync(temporary, target)
      } catch (error) {
        rmSync(temporary, { force: true })
        throw error
      }
      return
    }
    if (standing !== undefined) throw new Error(`filesystem directory destination already stands: ${path}`)
    const temporary = this.#temporaryPath(parent)
    try {
      mkdirSync(temporary)
      this.#writeDirectory(temporary, value)
      renameSync(temporary, target)
    } catch (error) {
      rmSync(temporary, { recursive: true, force: true })
      throw error
    }
  }

  #read(path: string, spoken: string): FileValue {
    this.#ancestors(path, spoken)
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) throw new Error(`filesystem value is a symbolic link: ${spoken}`)
    if (stat.isFile()) {
      return Object.freeze({ kind: "file", size: stat.size, read: () => this.#readBytes(path, spoken, stat.size) })
    }
    if (!stat.isDirectory()) throw new Error(`filesystem value has unsupported kind: ${spoken}`)
    const entries = readdirSync(path, { withFileTypes: true }).sort((left, right) => compareText(left.name, right.name)).map((entry) => {
      this.#segment(entry.name)
      const child = `${spoken.replace(/\/$/, "")}/${entry.name}`
      return Object.freeze({ name: entry.name, value: this.#read(resolve(path, entry.name), child) })
    })
    return Object.freeze({ kind: "directory", entries: Object.freeze(entries) })
  }

  #writeDirectory(path: string, value: Extract<FileValue, { kind: "directory" }>): void {
    const names = new Set<string>()
    for (const entry of [...value.entries].sort((left, right) => compareText(left.name, right.name))) {
      this.#segment(entry.name)
      if (names.has(entry.name)) throw new Error(`filesystem directory contains duplicate name: ${entry.name}`)
      names.add(entry.name)
      const target = resolve(path, entry.name)
      if (entry.value.kind === "file") {
        this.#writeFile(target, entry.value)
      }
      else {
        mkdirSync(target)
        this.#writeDirectory(target, entry.value)
      }
    }
  }

  #writeFile(path: string, value: Extract<FileValue, { kind: "file" }>): void {
    const bytes = value.read()
    if (bytes.length !== value.size) throw new Error(`filesystem file changed while writing: expected ${value.size} bytes, read ${bytes.length}`)
    const handle = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      let at = 0
      while (at < bytes.length) at += writeSync(handle, bytes, at)
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
  }

  #readBytes(path: string, spoken: string, size: number): Uint8Array {
    this.#ancestors(path, spoken)
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`filesystem value is no longer a file: ${spoken}`)
    if (stat.size !== size) throw new Error(`filesystem file changed before reading: ${spoken}`)
    const handle = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const bytes = new Uint8Array(readFileSync(handle))
      if (bytes.length !== size) throw new Error(`filesystem file changed while reading: ${spoken}`)
      return bytes
    } finally {
      closeSync(handle)
    }
  }

  #temporaryPath(parent: string): string {
    let path: string
    do {
      this.#temporary += 1
      path = resolve(parent, `.berry-write-${process.pid}-${this.#temporary}`)
    } while (existsSync(path))
    return path
  }

  /** The workspace's regular files, paths relative to the root, within the entries bound; symbolic links and the
   * directories a machine never treats as its work (.git, node_modules, .tmp, .berry) are not entered. */
  survey(entries: number): Readonly<{ files: readonly FileStat[]; partial: boolean }> {
    const files: FileStat[] = []
    let seen = 0
    let partial = false
    const walk = (directory: string, spoken: string): void => {
      let names: import("node:fs").Dirent[]
      try { names = readdirSync(directory, { withFileTypes: true }) } catch { partial = true; return }
      for (const entry of names.sort((left, right) => compareText(left.name, right.name))) {
        if ((seen += 1) > entries) { partial = true; return }
        const path = spoken === "" ? entry.name : `${spoken}/${entry.name}`
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) { if (!UNSURVEYED.has(entry.name)) walk(join(directory, entry.name), path); continue }
        if (!entry.isFile()) continue
        try {
          const stat = lstatSync(join(directory, entry.name))
          if (stat.isFile()) files.push({ path, size: stat.size, mtimeMs: stat.mtimeMs })
          else partial = true
        } catch { partial = true }
      }
    }
    walk(this.#root, "")
    return { files: Object.freeze(files), partial }
  }

  /** One file as it stands, its path spelled relative to the root when it lies under it, else as given. */
  stat(path: string): FileStat | undefined {
    let target: string
    try { target = this.#target(path) } catch { return undefined }
    try {
      const stat = lstatSync(target)
      if (!stat.isFile()) return undefined
      const under = relative(this.#root, target)
      return { path: under.startsWith("..") || isAbsolute(under) ? path : under.split(sep).join("/"), size: stat.size, mtimeMs: stat.mtimeMs }
    } catch { return undefined }
  }

  #target(path: string): string {
    if (path === "") throw new Error("filesystem path must be non-empty")
    const taught = this.#spellings.find(([spoken]) => path === spoken || path.startsWith(`${spoken}/`))
    const translated = taught === undefined ? path : `${taught[1]}${path.slice(taught[0].length)}`
    const target = isAbsolute(translated) ? resolve(translated) : resolve(this.#root, translated)
    this.#confined(target, path)
    return target
  }

  #confined(target: string, spoken: string): void {
    if (this.#confinement !== false && !inside(this.#confinement, target)) throw new Error(`filesystem path escapes its root: ${spoken}`)
    // Alternate streams and Win32 device names are not regular file values.
    if (process.platform === "win32") for (const part of target.slice(parse(target).root.length).split(sep)) this.#segment(part)
  }

  #ancestors(target: string, spoken: string): void {
    const root = this.#confinement === false ? parse(target).root : this.#confinement
    const trail = relative(root, target).split(sep).filter((part) => part !== "")
    let cursor = root
    for (const part of trail.slice(0, -1)) {
      cursor = resolve(cursor, part)
      const stat = lstatSync(cursor)
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`filesystem parent is not a directory: ${spoken}`)
    }
  }

  #parents(target: string, spoken: string): void {
    const root = this.#confinement === false ? parse(target).root : this.#confinement
    const trail = relative(root, target).split(sep).filter((part) => part !== "")
    let cursor = root
    for (const part of trail) {
      this.#segment(part)
      cursor = resolve(cursor, part)
      if (!existsSync(cursor)) mkdirSync(cursor)
      const stat = lstatSync(cursor)
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`filesystem parent is not a directory: ${spoken}`)
    }
  }

  #segment(name: string): void {
    if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) throw new Error(`filesystem name is not one segment: ${name}`)
    if (process.platform === "win32" && (/[<>:"|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))) throw new Error(`filesystem name is not a regular Windows file: ${name}`)
  }

  static #missing(error: unknown): boolean {
    if (typeof error !== "object" || error === null || !("code" in error)) return false
    const code = (error as Readonly<{ code?: unknown }>).code
    return code === "ENOENT" || code === "ENOTDIR"
  }
}
