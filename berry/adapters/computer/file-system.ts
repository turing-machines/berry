import { compareText } from "../../utils/text.ts"
import { constants, lstatSync, mkdirSync, realpathSync, type Stats } from "node:fs"
import { lstat, mkdir, mkdtemp, open, opendir, rename, rm } from "node:fs/promises"
import { dirname, isAbsolute, relative, resolve, sep, join, parse } from "node:path"
import type { Files, FileLimits, FileStat, FileValue } from "../../world/files.ts"
import { FileIo } from "../resources/file-io.ts"
import { readFileSnapshot } from "../resources/file-snapshot.ts"

export type FileSystemOptions = Readonly<{
  /** Where relative paths resolve: the workspace. */
  root: string
  create?: boolean
  spellings?: Readonly<Record<string, string>>
  /** The directory no path may leave; the root itself unless the host is the sandbox, when it is the host's root. */
  confinement?: string | false
  /** Physical traversal bounds, applied before returning a directory value. */
  limits?: Pick<FileLimits, "entries" | "depth">
  /** Share one admission owner across adapters in the same physical executor. */
  io?: FileIo
}>


/** Whether path is directory itself or lies beneath it; the filesystem root has no separator to append. */
const inside = (directory: string, path: string): boolean => path === directory || path.startsWith(directory.endsWith(sep) ? directory : `${directory}${sep}`)

/** Directories the survey does not enter at any depth: the record's own, a version store, dependency trees and caches, whose churn is no act of the model's (2026-09-09: 279 pip-cache files named in one receipt with restore roads). */
const UNSURVEYED: ReadonlySet<string> = new Set([".git", "node_modules", ".tmp", ".berry", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".cache", ".venv", "venv", ".tox", ".ipynb_checkpoints"])

/** The workspace is every program's HOME (the sandbox, its bridge and the host computer all set HOME to it), so what
 * stands at its root under a dot is a program's own state, never the person's work: npm's cache, Chromium's profiles
 * and crash reports, XDG .config/.local/.cache, shell histories. The survey does not enter it, so it is never retained
 * at birth nor named in a receipt; work under a dot name lives inside a project directory, where it is surveyed
 * (Stan staging trace 2026-09-23: 690 files / 57 MB surveyed and read at every boot, 2 files / 0.4 MB of them work;
 * ~34 MB of Chromium probe profiles entered the append-only record and boot grew from 1 s to 14–22 s). */
const homeState = (name: string, depth: number): boolean => depth === 0 && name.startsWith(".")

export class FileSystem implements Files {
  readonly #root: string
  readonly #confinement: string | false
  readonly #spellings: readonly (readonly [string, string])[]
  readonly #limits: Pick<FileLimits, "entries" | "depth">
  readonly #io: FileIo

  constructor(options: FileSystemOptions) {
    this.#io = options.io ?? new FileIo()
    this.#limits = Object.freeze({ entries: 10_000, depth: 64, ...options.limits })
    if (Object.values(this.#limits).some(value => !Number.isSafeInteger(value) || value < 1)) throw new Error("filesystem traversal bounds must be positive")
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

  async read(path: string): Promise<FileValue | undefined> {
    const target = this.#target(path)
    try { return await this.#io.observe(this, () => this.#read(target, path)) } catch (error) {
      if (FileSystem.#missing(error)) return undefined
      throw error
    }
  }

  async write(path: string, value: FileValue): Promise<void> {
    const target = this.#target(path)
    const parent = dirname(target)
    // mkdtemp gives each writer its own staging namespace. A collision or a
    // failed open can never cause cleanup to unlink another writer's staging file.
    const staging = await this.#io.observe(this, async () => {
      await this.#parents(parent, path)
      const standing = await lstat(target).catch(error => { if (FileSystem.#missing(error)) return undefined; throw error })
      if (standing?.isSymbolicLink() === true) throw new Error(`filesystem destination is a symbolic link: ${path}`)
      if (value.kind === "file" && standing !== undefined && !standing.isFile()) throw new Error(`filesystem destination is not a file: ${path}`)
      if (value.kind === "directory" && standing !== undefined) throw new Error(`filesystem directory destination already stands: ${path}`)
      return mkdtemp(join(parent, ".berry-write-"))
    })
    const temporary = join(staging, "value")
    try {
      if (value.kind === "file") await this.#writeFile(temporary, value)
      else { await mkdir(temporary); await this.#writeDirectory(temporary, value) }
      await this.#ancestors(target, path)
      await rename(temporary, target)
    } finally { await rm(staging, { recursive: true, force: true }) }
  }

  async #read(path: string, spoken: string, budget = { entries: this.#limits.entries }, depth = 0): Promise<FileValue> {
    if (depth > this.#limits.depth) throw new Error("filesystem tree exceeds its depth bound")
    await this.#ancestors(path, spoken)
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) throw new Error(`filesystem value is a symbolic link: ${spoken}`)
    if (stat.isFile()) {
      return Object.freeze({ kind: "file", size: stat.size, read: () => this.#readBytes(path, spoken, stat) })
    }
    if (!stat.isDirectory()) throw new Error(`filesystem value has unsupported kind: ${spoken}`)
    const entries: { name: string; value: FileValue }[] = []
    for await (const entry of await opendir(path)) {
      if (--budget.entries < 0) throw new Error("filesystem tree exceeds its entries bound")
      this.#segment(entry.name)
      const child = `${spoken.replace(/\/$/, "")}/${entry.name}`
      entries.push(Object.freeze({ name: entry.name, value: await this.#read(resolve(path, entry.name), child, budget, depth + 1) }))
    }
    return Object.freeze({ kind: "directory", entries: Object.freeze(entries.sort((left, right) => compareText(left.name, right.name))) })
  }

  async #writeDirectory(path: string, value: Extract<FileValue, { kind: "directory" }>): Promise<void> {
    const names = new Set<string>()
    for (const entry of [...value.entries].sort((left, right) => compareText(left.name, right.name))) {
      this.#segment(entry.name)
      if (names.has(entry.name)) throw new Error(`filesystem directory contains duplicate name: ${entry.name}`)
      names.add(entry.name)
      const target = resolve(path, entry.name)
      if (entry.value.kind === "file") {
        await this.#writeFile(target, entry.value)
      }
      else {
        await mkdir(target)
        await this.#writeDirectory(target, entry.value)
      }
    }
  }

  async #writeFile(path: string, value: Extract<FileValue, { kind: "file" }>): Promise<void> {
    // Sources may themselves read through this admission owner. Resolve them
    // before taking a destination slot; nested leases would deadlock a copy.
    this.#io.assertTransferSize(value.size)
    const bytes = await value.read()
    if (bytes.length !== value.size) throw new Error(`filesystem file changed while writing: expected ${value.size} bytes, read ${bytes.length}`)
    await this.#io.transfer(this, bytes.length, () => this.#writeBytes(path, bytes))
  }

  async #writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      let at = 0
      while (at < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, at, Math.min(256 * 1024, bytes.length - at), at)
        if (!bytesWritten) throw new Error("filesystem write made no progress")
        at += bytesWritten
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  async #readBytes(path: string, spoken: string, observed: Stats): Promise<Uint8Array> {
    return this.#io.transfer(this, observed.size, () => this.#readObservedBytes(path, spoken, observed))
  }

  async #readObservedBytes(path: string, spoken: string, observed: Stats): Promise<Uint8Array> {
    await this.#ancestors(path, spoken)
    return readFileSnapshot(path, observed)
  }

  /** The workspace's regular files, paths relative to the root, within the entries bound; symbolic links, programs'
   * own state at the root and the directories a machine never treats as its work (.git, node_modules) are not entered. */
  async survey(entries: number): Promise<Readonly<{ files: readonly FileStat[]; partial: boolean }>> {
    return this.#io.observe(this, () => this.#survey(entries))
  }

  async #survey(entries: number): Promise<Readonly<{ files: readonly FileStat[]; partial: boolean }>> {
    if (!Number.isSafeInteger(entries) || entries < 1) throw new Error("filesystem survey bound must be positive")
    const files: FileStat[] = []
    let seen = 0
    let partial = false
    const walk = async (directory: string, spoken: string, depth = 0): Promise<void> => {
      if (depth > this.#limits.depth || seen >= entries) { partial = true; return }
      try {
        for await (const entry of await opendir(directory)) {
          if ((seen += 1) > entries) { partial = true; return }
          const path = spoken === "" ? entry.name : `${spoken}/${entry.name}`
          if (entry.isSymbolicLink() || homeState(entry.name, depth)) continue
          if (entry.name.startsWith(".berry-write-")) continue
          if (entry.isDirectory()) { if (!UNSURVEYED.has(entry.name)) await walk(join(directory, entry.name), path, depth + 1); continue }
          if (!entry.isFile()) continue
          try {
            const stat = await lstat(join(directory, entry.name))
            if (stat.isFile()) files.push({ path, size: stat.size, mtimeMs: stat.mtimeMs })
            else partial = true
          } catch { partial = true }
        }
      } catch { partial = true }
    }
    await walk(this.#root, "")
    return { files: Object.freeze(files.sort((left, right) => compareText(left.path, right.path))), partial }
  }

  /** One directory's entry names, within the entries bound, without entering any of them: a link or a special file
   * beneath is a name like any other. Undefined when no directory stands at the path. */
  async list(path: string): Promise<readonly string[] | undefined> {
    const target = this.#target(path)
    return this.#io.observe(this, async () => {
      try {
        await this.#ancestors(target, path)
        if (!(await lstat(target)).isDirectory()) return undefined
        const names: string[] = []
        for await (const entry of await opendir(target)) {
          if (entry.name.startsWith(".berry-write-")) continue
          names.push(entry.name)
          if (names.length >= this.#limits.entries) break
        }
        return names
      } catch (error) {
        if (FileSystem.#missing(error)) return undefined
        throw error
      }
    })
  }

  /** One file as it stands, its path spelled relative to the root when it lies under it, else as given. */
  async stat(path: string): Promise<FileStat | undefined> {
    return this.#io.observe(this, () => this.#stat(path))
  }

  async #stat(path: string): Promise<FileStat | undefined> {
    let target: string
    try { target = this.#target(path) } catch { return undefined }
    try {
      await this.#ancestors(target, path)
      const stat = await lstat(target)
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

  async #ancestors(target: string, spoken: string): Promise<void> {
    const root = this.#confinement === false ? parse(target).root : this.#confinement
    const trail = relative(root, target).split(sep).filter((part) => part !== "")
    let cursor = root
    for (const part of trail.slice(0, -1)) {
      cursor = resolve(cursor, part)
      const stat = await lstat(cursor)
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`filesystem parent is not a directory: ${spoken}`)
    }
  }

  async #parents(target: string, spoken: string): Promise<void> {
    const root = this.#confinement === false ? parse(target).root : this.#confinement
    const trail = relative(root, target).split(sep).filter((part) => part !== "")
    let cursor = root
    for (const part of trail) {
      this.#segment(part)
      cursor = resolve(cursor, part)
      try { await mkdir(cursor) } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
      const stat = await lstat(cursor)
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
