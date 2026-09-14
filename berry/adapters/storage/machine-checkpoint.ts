import { constants, createReadStream, createWriteStream, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync, chmodSync, symlinkSync } from "node:fs"
import { dirname, isAbsolute, join, relative } from "node:path"
import { createHash } from "node:crypto"
import { Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { Memory } from "../../memory/memory.ts"
import { Address } from "../../memory/address.ts"
import { walk } from "../../memory/graph.ts"
import { FileStorage, FileHead } from "./file-storage.ts"
import { parseJson } from "../../utils/parse-json.cjs"

type Entry = { path: string; mode: number } & ({ kind: "directory" } | { kind: "link"; target: string } | { kind: "file"; bytes: number; hash: string })
type Manifest = { version: 1 | 2; head: string; entries: Entry[] }
export type CheckpointReceipt = Readonly<{ version: 1 | 2; head: string; manifestHash: string; bytes: number; entries: number }>
const hash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")
const sync = (path: string): void => { const fd = openSync(path, "r"); try { fsyncSync(fd) } finally { closeSync(fd) } }
const contained = (parent: string, child: string): boolean => { const path = relative(parent, child); return path === "" || (!path.startsWith("..") && !isAbsolute(path)) }
const regular = (path: string): Buffer => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { if (!fstatSync(fd).isFile()) throw new Error("checkpoint payload must be a regular file"); return readFileSync(fd) }
  finally { closeSync(fd) }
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
    for (const path of [state, workspace]) if (!isAbsolute(path) || realpathSync(path) !== path || !lstatSync(path).isDirectory()) throw new Error("checkpoint roots must be canonical directories")
    if (contained(state, workspace) || contained(workspace, state) || contained(state, destination) || contained(workspace, destination)) throw new Error("checkpoint roots must be disjoint")
    for (const path of [join(state, "blocks"), join(state, "heads")]) if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) throw new Error("checkpoint requires existing canonical graph directories")
    const memory = new Memory(new FileStorage(join(state, "blocks")))
    const head = new FileHead(state).read()
    if (!head) throw new Error("checkpoint requires a committed machine head")
    this.#newDirectory(destination)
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
      mkdirSync(join(destination, "files"), { mode: 0o700 })
      for (const block of walk(memory, head)) {
        const bytes = block.bytes(), index = entries.length
        add({ path: `state/blocks/${block.address}`, kind: "file", mode: 0o600, bytes: bytes.length, hash: hash(bytes) })
        writeFileSync(join(destination, "files", String(index)), bytes, { mode: 0o600, flag: "wx", flush: true })
      }
      try {
        const bytes = regular(join(state, "runtime-format.json")), index = entries.length
        add({ path: "state/runtime-format.json", kind: "file", mode: 0o600, bytes: bytes.length, hash: hash(bytes) })
        writeFileSync(join(destination, "files", String(index)), bytes, { mode: 0o600, flag: "wx", flush: true })
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
      const visit = async (directory: string, prefix: string): Promise<void> => {
        for (const name of readdirSync(directory).sort()) {
          if (prefix === "workspace" && this.#excluded.has(name)) continue
          signal.throwIfAborted()
          const source = join(directory, name), path = `${prefix}/${name}`, stat = lstatSync(source), mode = stat.mode & 0o777
          if (stat.isSymbolicLink()) add({ path, mode, kind: "link", target: readlinkSync(source) })
          else if (stat.isDirectory()) { add({ path, mode, kind: "directory" }); await visit(source, path) }
          else if (stat.isFile()) {
            if (total + stat.size > this.#bytes || entries.length >= this.#entries) throw new Error("checkpoint bounds exceeded")
            const copied = await this.#copy(source, join(destination, "files", String(entries.length)), stat.size, signal)
            const after = lstatSync(source)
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
      sync(join(destination, "files"))
      writeFileSync(join(destination, "manifest.json"), encoded, { mode: 0o600, flag: "wx", flush: true })
      sync(destination); sync(dirname(destination))
      return this.#manifest(destination, hash(encoded)).receipt
    } catch (error) { rmSync(destination, { recursive: true, force: true }); throw error }
  }

  async restore(source: string, expectedHash: string, destination: string, signal: AbortSignal): Promise<CheckpointReceipt> {
    const { manifest, receipt } = this.#manifest(source, expectedHash)
    if (contained(source, destination) || contained(destination, source)) throw new Error("checkpoint restore roots must be disjoint")
    this.#newDirectory(destination)
    try {
      const state = join(destination, "state"), workspace = join(destination, "workspace")
      mkdirSync(state, { mode: 0o700 }); mkdirSync(join(state, "blocks"), { mode: 0o700 }); mkdirSync(workspace, { mode: 0o700 })
      for (const [index, entry] of manifest.entries.entries()) {
        signal.throwIfAborted()
        const path = join(destination, entry.path)
        if (entry.kind === "directory") mkdirSync(path, { mode: 0o700 })
        if (entry.kind === "file") {
          const copied = await this.#copy(join(source, "files", String(index)), path, entry.bytes, signal)
          if (copied.hash !== entry.hash) throw new Error("checkpoint payload checksum differs")
          chmodSync(path, entry.mode)
        }
      }
      // Validate canonical Blocks and their complete closure through the standing Memory API.
      const memory = new Memory(new FileStorage(join(state, "blocks"))), head = Address.parse(manifest.head)
      let blocks = 0
      for (const _ of walk(memory, head)) { signal.throwIfAborted(); blocks++ }
      if (blocks !== manifest.entries.filter(entry => entry.path.startsWith("state/blocks/")).length) throw new Error("checkpoint contains graph data outside the selected closure")
      for (const entry of manifest.entries) if (entry.kind === "link") symlinkSync(entry.target, join(destination, entry.path))
      for (const entry of [...manifest.entries].reverse()) if (entry.kind === "directory") { sync(join(destination, entry.path)); chmodSync(join(destination, entry.path), entry.mode) }
      sync(join(state, "blocks")); sync(workspace)
      new FileHead(state).compareExchange(undefined, head)
      sync(state); sync(destination); sync(dirname(destination))
      return receipt
    } catch (error) {
      for (const entry of manifest.entries) if (entry.kind === "directory") {
        try { chmodSync(join(destination, entry.path), 0o700) } catch { /* It may not have been created. */ }
      }
      rmSync(destination, { recursive: true, force: true }); throw error
    }
  }

  #manifest(source: string, expectedHash: string): { manifest: Manifest; receipt: CheckpointReceipt } {
    if (!/^[a-f0-9]{64}$/.test(expectedHash) || realpathSync(source) !== source || realpathSync(join(source, "files")) !== join(source, "files")) throw new Error("invalid checkpoint source")
    if (lstatSync(join(source, "manifest.json")).size > 64 * 1048576) throw new Error("checkpoint manifest exceeds its bound")
    const encoded = regular(join(source, "manifest.json"))
    if (hash(encoded) !== expectedHash) throw new Error("checkpoint manifest checksum differs")
    const manifest = parseJson(encoded.toString()) as Manifest
    if (JSON.stringify(manifest) !== encoded.toString() || Object.keys(manifest).sort().join(",") !== "entries,head,version" || ![1, 2].includes(manifest.version) || !/^[a-f0-9]{64}$/.test(manifest.head) || !Array.isArray(manifest.entries) || manifest.entries.length > this.#entries) throw new Error("invalid checkpoint manifest")
    const seen = new Map<string, string>()
    let bytes = 0
    for (const entry of manifest.entries) {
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

  #newDirectory(path: string): void {
    if (!isAbsolute(path) || realpathSync(dirname(path)) !== dirname(path)) throw new Error("checkpoint destination requires a canonical existing parent")
    mkdirSync(path, { mode: 0o700 }) // Exclusive: even an empty existing destination is never replaced.
  }

  async #copy(source: string, destination: string, expected: number, signal: AbortSignal): Promise<{ bytes: number; hash: string }> {
    const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW)
    if (!fstatSync(fd).isFile()) { closeSync(fd); throw new Error("checkpoint payload must be a regular file") }
    let bytes = 0
    const digest = createHash("sha256")
    await pipeline(createReadStream(source, { fd, autoClose: true }), new Transform({ transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length
      if (bytes > expected) { done(new Error("checkpoint file exceeds declared size")); return }
      digest.update(chunk); done(null, chunk)
    } }), createWriteStream(destination, { flags: "wx", mode: 0o600, flush: true }), { signal })
    if (bytes !== expected) throw new Error("checkpoint file size differs")
    return { bytes, hash: digest.digest("hex") }
  }
}
