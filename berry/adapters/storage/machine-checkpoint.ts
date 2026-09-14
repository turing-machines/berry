import { constants, createWriteStream } from "node:fs"
import { open, lstat, mkdir, readdir, readlink, realpath, rm, writeFile, chmod, symlink } from "node:fs/promises"
import { setImmediate as yieldHost } from "node:timers/promises"
import { dirname, isAbsolute, join, relative } from "node:path"
import { createHash } from "node:crypto"
import { Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { Memory } from "../../memory/memory.ts"
import { Address } from "../../memory/address.ts"
import { walkAsync } from "../../memory/graph.ts"
import { FileStorage, FileHead } from "./file-storage.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import { readFileSnapshot } from "../resources/file-snapshot.ts"

type Entry = { path: string; mode: number } & ({ kind: "directory" } | { kind: "link"; target: string } | { kind: "file"; bytes: number; hash: string })
type Manifest = { version: 1 | 2; head: string; entries: Entry[] }
export type CheckpointReceipt = Readonly<{ version: 1 | 2; head: string; manifestHash: string; bytes: number; entries: number }>
const hash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")
const sync = async (path: string): Promise<void> => {
  if (process.platform === "win32") return // File bytes are flushed; Node does not expose Win32 directory flush.
  const file = await open(path, "r")
  try { await file.sync() } finally { await file.close() }
}
const contained = (parent: string, child: string): boolean => { const path = relative(parent, child); return path === "" || (!path.startsWith("..") && !isAbsolute(path)) }
const regular = async (path: string): Promise<Buffer> => {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size > 64 * 1048576) throw new Error("checkpoint metadata must be a bounded regular file")
  const bytes = await readFileSnapshot(path, stat)
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** Portable graph selection and workspace, without service configuration. The caller must stop all writers. */
export class MachineCheckpoint {
  readonly #bytes: number
  readonly #entries: number
  readonly #excluded: ReadonlySet<string>
  constructor(limits: Readonly<{ bytes: number; entries: number; excludeWorkspace?: readonly string[] }>) {
    if (!Number.isSafeInteger(limits.bytes) || limits.bytes < 1 || limits.bytes > 1024 ** 4 || !Number.isSafeInteger(limits.entries) || limits.entries < 1 || limits.entries > 1_000_000) throw new Error("invalid checkpoint bounds")
    this.#bytes = limits.bytes; this.#entries = limits.entries
    const excluded = limits.excludeWorkspace ?? []
    if (excluded.some(path => !path || path === "." || path === ".." || /[\\/\0]/.test(path))) throw new Error("checkpoint exclusions must be workspace root names")
    this.#excluded = new Set(excluded)
  }

  async capture(state: string, workspace: string, destination: string, signal: AbortSignal): Promise<CheckpointReceipt> {
    signal.throwIfAborted()
    for (const path of [state, workspace]) if (!isAbsolute(path) || await realpath(path) !== path || !(await lstat(path)).isDirectory()) throw new Error("checkpoint roots must be canonical directories")
    if (contained(state, workspace) || contained(workspace, state) || contained(state, destination) || contained(workspace, destination)) throw new Error("checkpoint roots must be disjoint")
    for (const path of [join(state, "blocks"), join(state, "heads")]) if (await realpath(path) !== path || !(await lstat(path)).isDirectory()) throw new Error("checkpoint requires existing canonical graph directories")
    const memory = new Memory(new FileStorage(join(state, "blocks")))
    const head = new FileHead(state).read()
    if (!head) throw new Error("checkpoint requires a committed machine head")
    await this.#newDirectory(destination)
    const entries: Entry[] = []
    let total = 0
    const add = (entry: Entry): void => {
      signal.throwIfAborted()
      if (entries.length >= this.#entries) throw new Error("checkpoint entry limit exceeded")
      if (entry.kind === "file") total += entry.bytes
      if (total > this.#bytes) throw new Error("checkpoint byte limit exceeded")
      entries.push(entry)
    }
    try {
      await mkdir(join(destination, "files"), { mode: 0o700 })
      for await (const block of walkAsync(memory, head, this.#pause(signal))) {
        const bytes = block.bytes(), index = entries.length
        add({ path: `state/blocks/${block.address}`, kind: "file", mode: 0o600, bytes: bytes.length, hash: hash(bytes) })
        await writeFile(join(destination, "files", String(index)), bytes, { mode: 0o600, flag: "wx", flush: true, signal })
      }
      try {
        const bytes = await regular(join(state, "runtime-format.json")), index = entries.length
        add({ path: "state/runtime-format.json", kind: "file", mode: 0o600, bytes: bytes.length, hash: hash(bytes) })
        await writeFile(join(destination, "files", String(index)), bytes, { mode: 0o600, flag: "wx", flush: true, signal })
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
      const visit = async (directory: string, prefix: string): Promise<void> => {
        for (const name of (await readdir(directory)).sort()) {
          if (prefix === "workspace" && this.#excluded.has(name)) continue
          signal.throwIfAborted()
          const source = join(directory, name), path = `${prefix}/${name}`, stat = await lstat(source), mode = stat.mode & 0o777
          if (stat.isSymbolicLink()) add({ path, mode, kind: "link", target: await readlink(source) })
          else if (stat.isDirectory()) { add({ path, mode, kind: "directory" }); await visit(source, path) }
          else if (stat.isFile()) {
            if (total + stat.size > this.#bytes || entries.length >= this.#entries) throw new Error("checkpoint bounds exceeded")
            const copied = await this.#copy(source, join(destination, "files", String(entries.length)), stat.size, signal)
            const after = await lstat(source)
            if (stat.dev !== after.dev || stat.ino !== after.ino || stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs) throw new Error("workspace changed during checkpoint")
            add({ path, mode, kind: "file", bytes: copied.bytes, hash: copied.hash })
          } else throw new Error("checkpoint cannot preserve a live socket or special device")
        }
      }
      await visit(workspace, "workspace")
      if (!new FileHead(state).read()?.equals(head)) throw new Error("machine changed during checkpoint")
      const manifest: Manifest = { version: entries.some(entry => entry.path === "state/runtime-format.json") ? 2 : 1, head: head.toString(), entries }
      const encoded = Buffer.from(JSON.stringify(manifest))
      if (encoded.length > 64 * 1048576) throw new Error("checkpoint manifest exceeds its bound")
      signal.throwIfAborted()
      await sync(join(destination, "files"))
      await writeFile(join(destination, "manifest.json"), encoded, { mode: 0o600, flag: "wx", flush: true, signal })
      await sync(destination); await sync(dirname(destination))
      return (await this.#manifest(destination, hash(encoded), signal)).receipt
    } catch (error) { await rm(destination, { recursive: true, force: true }); throw error }
  }

  async restore(source: string, expectedHash: string, destination: string, signal: AbortSignal): Promise<CheckpointReceipt> {
    const { manifest, receipt } = await this.#manifest(source, expectedHash, signal)
    if (contained(source, destination) || contained(destination, source)) throw new Error("checkpoint restore roots must be disjoint")
    await this.#newDirectory(destination)
    try {
      const state = join(destination, "state"), workspace = join(destination, "workspace")
      await mkdir(state, { mode: 0o700 }); await mkdir(join(state, "blocks"), { mode: 0o700 }); await mkdir(workspace, { mode: 0o700 })
      for (const [index, entry] of manifest.entries.entries()) {
        signal.throwIfAborted()
        const path = join(destination, entry.path)
        if (entry.kind === "directory") await mkdir(path, { mode: 0o700 })
        if (entry.kind === "file") {
          const copied = await this.#copy(join(source, "files", String(index)), path, entry.bytes, signal)
          if (copied.hash !== entry.hash) throw new Error("checkpoint payload checksum differs")
          await chmod(path, entry.mode)
        }
      }
      // Validate canonical Blocks and their complete closure through the standing Memory API.
      const memory = new Memory(new FileStorage(join(state, "blocks"))), head = Address.parse(manifest.head)
      let blocks = 0
      for await (const _ of walkAsync(memory, head, this.#pause(signal))) {
        signal.throwIfAborted()
        blocks++
      }
      if (blocks !== manifest.entries.filter(entry => entry.path.startsWith("state/blocks/")).length) throw new Error("checkpoint contains graph data outside the selected closure")
      for (const entry of manifest.entries) if (entry.kind === "link") await symlink(entry.target, join(destination, entry.path))
      for (const entry of [...manifest.entries].reverse()) if (entry.kind === "directory") { await sync(join(destination, entry.path)); await chmod(join(destination, entry.path), entry.mode) }
      await sync(join(state, "blocks")); await sync(workspace)
      signal.throwIfAborted()
      if (!new FileHead(state).compareExchange(undefined, head)) throw new Error("checkpoint destination head changed concurrently")
      await sync(state); await sync(destination); await sync(dirname(destination))
      return receipt
    } catch (error) {
      for (const entry of manifest.entries) if (entry.kind === "directory") {
        try { await chmod(join(destination, entry.path), 0o700) } catch { /* It may not have been created. */ }
      }
      await rm(destination, { recursive: true, force: true }); throw error
    }
  }

  async #manifest(source: string, expectedHash: string, signal: AbortSignal): Promise<{ manifest: Manifest; receipt: CheckpointReceipt }> {
    signal.throwIfAborted()
    if (!/^[a-f0-9]{64}$/.test(expectedHash) || await realpath(source) !== source || await realpath(join(source, "files")) !== join(source, "files")) throw new Error("invalid checkpoint source")
    if ((await lstat(join(source, "manifest.json"))).size > 64 * 1048576) throw new Error("checkpoint manifest exceeds its bound")
    const encoded = await regular(join(source, "manifest.json"))
    if (hash(encoded) !== expectedHash) throw new Error("checkpoint manifest checksum differs")
    const manifest = parseJson(encoded.toString()) as Manifest
    if (JSON.stringify(manifest) !== encoded.toString() || Object.keys(manifest).sort().join(",") !== "entries,head,version" || ![1, 2].includes(manifest.version) || !/^[a-f0-9]{64}$/.test(manifest.head) || !Array.isArray(manifest.entries) || manifest.entries.length > this.#entries) throw new Error("invalid checkpoint manifest")
    const seen = new Map<string, string>()
    let bytes = 0
    for (const entry of manifest.entries) {
      if (seen.size % 256 === 0) await yieldHost(undefined, { signal })
      if (!entry || typeof entry.path !== "string" || entry.path.length > 4096 || entry.path.includes("\0") || entry.path.includes("\\") || entry.path.split("/").some(part => !part || part === "." || part === "..") || seen.has(entry.path) ||
        !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777) throw new Error("invalid checkpoint entry")
      const fields = entry.kind === "file" ? "bytes,hash,kind,mode,path" : entry.kind === "link" ? "kind,mode,path,target" : "kind,mode,path"
      if (Object.keys(entry).sort().join(",") !== fields) throw new Error("invalid checkpoint entry fields")
      if (entry.path.startsWith("state/")) {
        if ((!/^state\/blocks\/[a-f0-9]{64}$/.test(entry.path) && !(manifest.version === 2 && entry.path === "state/runtime-format.json")) || entry.kind !== "file") throw new Error("checkpoint state includes service configuration")
      } else if (!entry.path.startsWith("workspace/")) throw new Error("checkpoint path escapes its roots")
      else {
        const parent = entry.path.slice(0, entry.path.lastIndexOf("/"))
        if (parent !== "workspace" && seen.get(parent) !== "directory") throw new Error("checkpoint parent is absent or not a directory")
      }
      if (entry.kind === "file") {
        if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || !/^[a-f0-9]{64}$/.test(entry.hash)) throw new Error("invalid checkpoint file")
        bytes += entry.bytes
        if (bytes > this.#bytes) throw new Error("checkpoint byte limit exceeded")
      } else if (entry.kind === "link") { if (typeof entry.target !== "string" || !entry.target || entry.target.length > 4096 || entry.target.includes("\0")) throw new Error("invalid checkpoint link") }
      else if (entry.kind !== "directory") throw new Error("invalid checkpoint entry kind")
      seen.set(entry.path, entry.kind)
    }
    return { manifest, receipt: { version: manifest.version, head: manifest.head, manifestHash: expectedHash, bytes, entries: manifest.entries.length } }
  }

  async #newDirectory(path: string): Promise<void> {
    if (!isAbsolute(path) || await realpath(dirname(path)) !== dirname(path)) throw new Error("checkpoint destination requires a canonical existing parent")
    await mkdir(path, { mode: 0o700 }) // Exclusive: even an empty existing destination is never replaced.
  }

  async #copy(source: string, destination: string, expected: number, signal: AbortSignal): Promise<{ bytes: number; hash: string }> {
    const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!(await file.stat()).isFile()) throw new Error("checkpoint payload must be a regular file")
      let bytes = 0
      const digest = createHash("sha256")
      await pipeline(file.createReadStream({ autoClose: false }), new Transform({ transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length
        if (bytes > expected) { done(new Error("checkpoint file exceeds declared size")); return }
        digest.update(chunk); done(null, chunk)
      } }), createWriteStream(destination, { flags: "wx", mode: 0o600, flush: true }), { signal })
      if (bytes !== expected) throw new Error("checkpoint file size differs")
      return { bytes, hash: digest.digest("hex") }
    } finally { await file.close() }
  }

  #pause(signal: AbortSignal): () => Promise<void> {
    let visited = 0
    return async () => {
      signal.throwIfAborted()
      if (++visited % 32 === 0) await yieldHost(undefined, { signal })
    }
  }
}
