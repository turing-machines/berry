import type { Address } from "../memory/address.ts"
import type { Content, Provenance } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { Tree } from "../memory/tree.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { Tool, ToolInvocation } from "./tool.ts"

export type FileNode =
  | Readonly<{ kind: "file"; mediaType: string; size: number; chunks(): Iterable<Uint8Array> }>
  | Readonly<{ kind: "tree"; entries: readonly Readonly<{ label: string; node: FileNode }>[] }>

/** The filesystem port carries external structure and bytes only. It has no
 * authority to mint graph facts; FileGraph is the sole normalization seam. */
export interface FilePort {
  read(path: string): FileNode
  write(path: string, node: FileNode): void
}

const MEDIA_TYPES: Readonly<Record<string, string>> = Object.freeze({
  ".aac": "audio/aac",
  ".avi": "video/x-msvideo",
  ".bin": "application/octet-stream",
  ".bmp": "image/bmp",
  ".csv": "text/csv",
  ".css": "text/css",
  ".gif": "image/gif",
  ".htm": "text/html",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript",
  ".jsx": "text/jsx",
  ".json": "application/json",
  ".m4a": "audio/mp4",
  ".md": "text/markdown",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".mpeg": "video/mpeg",
  ".oga": "audio/ogg",
  ".ogg": "audio/ogg",
  ".ogv": "video/ogg",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".toml": "application/toml",
  ".ts": "text/typescript",
  ".tsx": "text/tsx",
  ".tar": "application/x-tar",
  ".txt": "text/plain",
  ".wav": "audio/wav",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".zip": "application/zip",
})
const READ_FILE_BYTES = 16 * 1024 * 1024

/** Name-based media inference is one composition policy for otherwise
 * untyped host files. Explicit transport declarations always take precedence. */
export const mediaTypeOf = (path: string): string => {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
  const at = name.lastIndexOf(".")
  const extension = at <= 0 ? "" : name.slice(at).toLowerCase()
  return MEDIA_TYPES[extension] ?? "application/octet-stream"
}

type PathFile = Readonly<{ path: string; mediaType: string; bytes: Uint8Array }>
type MutableTree = { file?: Readonly<{ mediaType: string; size: number; chunks(): Iterable<Uint8Array> }>; children: Map<string, MutableTree> }

/** The one reversible normalization between an external file tree and the
 * graph arrangement Payload | Tree. Paths are derived only at the boundary. */
export class FileGraph {
  readonly #memory: Memory

  constructor(memory: Memory) {
    this.#memory = memory
  }

  capture(node: FileNode, provenance: Provenance = "world"): Address {
    this.#validate(node)
    return this.#capture(node, provenance)
  }

  #capture(node: FileNode, provenance: Provenance): Address {
    if (node.kind === "file") {
      const payload = Payload.fromPieces(this.#memory, node.chunks(), node.mediaType, provenance)
      if (payload.size !== node.size) throw new Error(`file changed while entering graph memory: expected ${node.size} bytes, read ${payload.size}`)
      return payload.descriptor
    }
    const entries = node.entries.map((entry) => {
      return { label: entry.label, address: this.#capture(entry.node, provenance) }
    })
    return new Tree(entries).write(this.#memory, provenance)
  }

  async captureStream(pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, mediaType: string, provenance: Provenance = "world"): Promise<Payload> {
    if (mediaType === "") throw new Error("file mediaType must not be empty")
    return Payload.write(this.#memory, pieces, mediaType, provenance)
  }

  capturePaths(files: readonly PathFile[], provenance: Provenance = "process"): Address {
    if (files.length === 0) throw new Error("a file tree must contain at least one file")
    const root: MutableTree = { children: new Map() }
    for (const file of files) {
      const path = this.#path(file.path)
      let cursor = root
      for (const [at, label] of path.entries()) {
        if (cursor.file !== undefined) throw new Error(`file path crosses a file: ${file.path}`)
        const child = cursor.children.get(label) ?? { children: new Map() }
        cursor.children.set(label, child)
        cursor = child
        if (at === path.length - 1) {
          if (cursor.file !== undefined || cursor.children.size > 0) throw new Error(`file path occurs twice or conflicts with a directory: ${file.path}`)
          if (file.mediaType === "") throw new Error(`file ${file.path} has no media type`)
          cursor.file = { mediaType: file.mediaType, size: file.bytes.length, chunks: () => [file.bytes] }
        }
      }
    }
    return this.capture(this.#node(root), provenance)
  }

  project(root: Address): FileNode {
    const block = this.#memory.get(root)
    if (block === undefined) throw new Error(`file graph does not stand: ${root}`)
    const tree = Tree.of(block)
    if (tree !== undefined) {
      return {
        kind: "tree",
        entries: tree.entries.map((entry) => ({ label: entry.label, node: this.project(entry.address) })),
      }
    }
    if (block.body.kind === "bytes") {
      const payload = Payload.open(this.#memory, root)
      return { kind: "file", mediaType: payload.mediaType, size: payload.size, chunks: () => payload.chunks() }
    }
    if (block.body.kind === "data" && block.body.content.every((part) => part.kind === "text")) {
      const text = block.body.content.map((part) => part.kind === "text" ? part.text : "").join("")
      const bytes = new TextEncoder().encode(text)
      return { kind: "file", mediaType: "text/plain", size: bytes.length, chunks: () => [bytes] }
    }
    throw new Error(`${root} is neither a Payload nor a Tree of file values`)
  }

  #node(tree: MutableTree): FileNode {
    if (tree.file !== undefined) {
      if (tree.children.size > 0) throw new Error("one external path cannot be both a file and a directory")
      return { kind: "file", mediaType: tree.file.mediaType, size: tree.file.size, chunks: tree.file.chunks }
    }
    return {
      kind: "tree",
      entries: [...tree.children].map(([label, child]) => ({ label, node: this.#node(child) })),
    }
  }

  #validate(node: FileNode): void {
    if (node.kind === "file") {
      if (node.mediaType === "") throw new Error("file mediaType must not be empty")
      if (!Number.isSafeInteger(node.size) || node.size < 0) throw new Error("file size must be a non-negative integer")
      return
    }
    const labels = new Set<string>()
    for (const entry of node.entries) {
      this.#segment(entry.label)
      if (labels.has(entry.label)) throw new Error(`file tree label occurs twice: ${entry.label}`)
      labels.add(entry.label)
      this.#validate(entry.node)
    }
  }

  #path(path: string): readonly string[] {
    if (path === "" || path.startsWith("/") || path.endsWith("/") || path.includes("\\")) throw new Error(`file path is not relative: ${path}`)
    const segments = path.split("/")
    for (const segment of segments) this.#segment(segment)
    return segments
  }

  #segment(label: string): void {
    if (label === "" || label === "." || label === ".." || label.includes("/") || label.includes("\\") || label.includes("\0")) {
      throw new Error(`file tree label is not one segment: ${label}`)
    }
  }
}

type FileToolsOptions = Readonly<{ files: FilePort; graph: FileGraph }>

abstract class FileTool implements Tool {
  abstract readonly definition: ToolDefinition
  readonly files: FilePort
  readonly graph: FileGraph

  constructor(options: FileToolsOptions) {
    this.files = options.files
    this.graph = options.graph
  }

  abstract invoke(args: Json, signal?: AbortSignal, invocation?: ToolInvocation): Promise<Content>

  input(args: Json, allowed: readonly string[]): Readonly<Record<string, Json>> {
    if (typeof args !== "object" || args === null || Array.isArray(args)) throw new Error(`${this.definition.name} input must be an object`)
    const input = args as Readonly<Record<string, Json>>
    if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Error(`${this.definition.name} has an unknown argument`)
    return input
  }

  path(input: Readonly<Record<string, Json>>): string {
    const path = input["path"]
    if (typeof path !== "string" || path === "") throw new Error(`${this.definition.name}.path must be a non-empty string`)
    return path
  }

  address(input: Readonly<Record<string, Json>>, invocation?: ToolInvocation): Address {
    const from = input["from"]
    if (typeof from !== "string" || from === "") throw new Error(`${this.definition.name}.from must be one visible address`)
    const address = invocation?.references.get(from)
    if (address === undefined) throw new Error(`${this.definition.name}.from is not one visible address`)
    return address
  }
}

class ReadFile extends FileTool {
  readonly definition: ToolDefinition = {
    name: "read_file",
    description: "Read a bounded UTF-8 workspace file snapshot with a 1-indexed line-number overlay. Numbers are navigation metadata, not file content. Use offset and limit for paging; binary files are refused and should be pinned instead.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace." },
        offset: { type: "integer", minimum: 1, description: "First line to return; defaults to 1." },
        limit: { type: "integer", minimum: 1, maximum: 2000, description: "Maximum lines to return; defaults to 200." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json): Promise<Content> {
    const input = this.input(args, ["path", "offset", "limit"])
    const path = this.path(input)
    const offset = input["offset"] ?? 1
    const limit = input["limit"] ?? 200
    if (!Number.isSafeInteger(offset) || (offset as number) < 1) throw new Error("read_file.offset must be a positive integer")
    if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 2000) throw new Error("read_file.limit must be an integer from 1 through 2000")
    const node = this.files.read(path)
    if (node.kind !== "file") throw new Error(`${path} is not a file`)
    if (node.size > READ_FILE_BYTES) throw new Error(`read_file is bounded to ${READ_FILE_BYTES} bytes; use pin_file for the complete value or computer for a selected range`)

    const selected: string[] = []
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let pending = ""
    let total = 0
    let bytes = 0
    let budget = 64 * 1024
    const line = (text: string): void => {
      total += 1
      if (total < (offset as number) || selected.length >= (limit as number) || budget <= 0) return
      const clipped = text.length > 1000 ? `${text.slice(0, 1000)} … [+${text.length - 1000} chars]` : text
      const rendered = `${total}\t${clipped}`
      if (rendered.length + 1 > budget && selected.length > 0) return
      selected.push(rendered)
      budget -= rendered.length + 1
    }
    try {
      for (const chunk of node.chunks()) {
        bytes += chunk.length
        if (chunk.includes(0)) throw new Error("file contains NUL bytes")
        pending += decoder.decode(chunk, { stream: true })
        let at = pending.indexOf("\n")
        while (at >= 0) {
          line(pending.slice(0, at))
          pending = pending.slice(at + 1)
          at = pending.indexOf("\n")
        }
      }
      pending += decoder.decode()
    } catch (error) {
      throw new Error(`read_file reads UTF-8 text; pin_file admits binary bytes (${error instanceof Error ? error.message : "decode failed"})`)
    }
    if (bytes !== node.size) throw new Error(`file changed while being read: expected ${node.size} bytes, read ${bytes}`)
    if (pending !== "") line(pending)
    if (total > 0 && (offset as number) > total) throw new Error(`read_file.offset ${(offset as number)} is past the end of ${path} (${total} lines)`)
    const next = (offset as number) - 1 + selected.length < total ? (offset as number) + selected.length : null
    return [
      { kind: "text", text: total === 0 ? "(empty file)" : selected.join("\n") },
      { kind: "json", value: { ok: true, path, mediaType: node.mediaType, size: node.size, offset, lines: selected.length, total, next } },
    ]
  }
}

type ExactEdit = Readonly<{
  old: string
  replacement: string
  all: boolean
  expect?: number
}>

type AppliedEdit = Readonly<{
  line: number
  replacements: number
  anchor?: string
}>

/** A workspace edit is a finite exact transformation. The mutable file is
 * changed only after every precondition holds; the resulting value crosses
 * the same FileGraph seam as every other file ingress (§5, §10). */
class EditFile extends FileTool {
  readonly definition: ToolDefinition = {
    name: "edit_file",
    description: "Atomically edit one UTF-8 workspace file by one or more exact text replacements. Edits apply in order. Each old value must match exactly once unless all is true; expect asserts the exact match count. A failure leaves the file unchanged. Line numbers in read_file output are navigation metadata and must not be copied into old. The complete resulting file is returned as one immutable graph value.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Existing file path relative to the workspace." },
        edits: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              old: { type: "string", description: "Exact non-empty text currently in the file." },
              new: { type: "string", description: "Replacement text; an empty value deletes the match." },
              all: { type: "boolean", description: "Replace every exact match instead of requiring one." },
              expect: { type: "integer", minimum: 1, description: "Require exactly this many matches." },
            },
            required: ["old", "new"],
            additionalProperties: false,
          },
        },
      },
      required: ["path", "edits"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json): Promise<Content> {
    const input = this.input(args, ["path", "edits"])
    const path = this.path(input)
    const edits = this.#edits(input["edits"])
    const source = this.files.read(path)
    if (source.kind !== "file") throw new Error(`${path} is not a file`)
    if (source.size > READ_FILE_BYTES) throw new Error(`edit_file is bounded to ${READ_FILE_BYTES} bytes; use computer for a larger transformation`)

    let text = this.#text(source)
    const original = text
    const applied: AppliedEdit[] = []
    for (const [at, edit] of edits.entries()) {
      const offsets = this.#offsets(text, edit.old)
      const prefix = edits.length === 1 ? "" : `edit ${at + 1}: `
      if (offsets.length === 0) throw new Error(`${prefix}old text does not occur; file unchanged`)
      if (edit.expect !== undefined && offsets.length !== edit.expect) {
        throw new Error(`${prefix}old text occurs ${offsets.length} times, expected ${edit.expect}; file unchanged`)
      }
      if (!edit.all && offsets.length !== 1) {
        const lines = offsets.slice(0, 10).map((offset) => this.#lineAt(text, offset))
        throw new Error(`${prefix}old text occurs ${offsets.length} times at lines ${lines.join(", ")}; add context or set all true; file unchanged`)
      }
      const selected = edit.all ? offsets : offsets.slice(0, 1)
      const line = this.#lineAt(text, selected[0] as number)
      text = this.#replace(text, edit.old, edit.replacement, selected)
      applied.push({
        line,
        replacements: selected.length,
        ...(edit.replacement === "" ? {} : { anchor: edit.replacement }),
      })
    }

    const bytes = new TextEncoder().encode(text)
    const result: FileNode = { kind: "file", mediaType: source.mediaType, size: bytes.length, chunks: () => [bytes] }
    if (text !== original) this.files.write(path, result)
    const root = this.graph.capture(result, "world")
    const reports = applied.map((edit) => ({ line: this.#finalLine(text, edit), replacements: edit.replacements }))
    return [
      { kind: "text", text: this.#snippet(text, reports.map((report) => report.line)) },
      { kind: "json", value: { ok: true, path, mediaType: result.mediaType, size: result.size, edits: reports, noop: text === original, bindings: [path] } },
      { kind: "block", block: root },
    ]
  }

  #edits(value: Json | undefined): readonly ExactEdit[] {
    if (!Array.isArray(value) || value.length === 0) throw new Error("edit_file.edits must be a non-empty array")
    return value.map((held, at): ExactEdit => {
      if (typeof held !== "object" || held === null || Array.isArray(held)) throw new Error(`edit_file edit ${at + 1} must be an object`)
      const edit = held as Readonly<Record<string, Json>>
      if (Object.keys(edit).some((key) => !["old", "new", "all", "expect"].includes(key))) throw new Error(`edit_file edit ${at + 1} has an unknown argument`)
      const old = edit["old"]
      const replacement = edit["new"]
      const all = edit["all"]
      const expect = edit["expect"]
      if (typeof old !== "string" || old === "") throw new Error(`edit_file edit ${at + 1}.old must be non-empty text`)
      if (typeof replacement !== "string") throw new Error(`edit_file edit ${at + 1}.new must be text`)
      if (all !== undefined && typeof all !== "boolean") throw new Error(`edit_file edit ${at + 1}.all must be boolean`)
      if (expect !== undefined && (!Number.isSafeInteger(expect) || (expect as number) < 1)) throw new Error(`edit_file edit ${at + 1}.expect must be a positive integer`)
      return { old, replacement, all: all === true, ...(expect === undefined ? {} : { expect: expect as number }) }
    })
  }

  #text(node: Extract<FileNode, { kind: "file" }>): string {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let text = ""
    let size = 0
    try {
      for (const chunk of node.chunks()) {
        if (chunk.includes(0)) throw new Error("file contains NUL bytes")
        size += chunk.length
        text += decoder.decode(chunk, { stream: true })
      }
      text += decoder.decode()
    } catch (error) {
      throw new Error(`edit_file edits UTF-8 text; pin_file admits binary bytes (${error instanceof Error ? error.message : "decode failed"})`)
    }
    if (size !== node.size) throw new Error(`file changed while being edited: expected ${node.size} bytes, read ${size}`)
    return text
  }

  #offsets(text: string, value: string): readonly number[] {
    const offsets: number[] = []
    for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) offsets.push(at)
    return offsets
  }

  #replace(text: string, old: string, replacement: string, offsets: readonly number[]): string {
    let result = text
    for (const offset of [...offsets].reverse()) result = result.slice(0, offset) + replacement + result.slice(offset + old.length)
    return result
  }

  #lineAt(text: string, offset: number): number {
    let line = 1
    for (let at = text.indexOf("\n"); at >= 0 && at < offset; at = text.indexOf("\n", at + 1)) line += 1
    return line
  }

  #finalLine(text: string, edit: AppliedEdit): number {
    if (edit.anchor === undefined) return Math.min(edit.line, Math.max(1, text.split("\n").length))
    const lines = this.#offsets(text, edit.anchor).map((offset) => this.#lineAt(text, offset))
    return lines.reduce((nearest, line) => Math.abs(line - edit.line) < Math.abs(nearest - edit.line) ? line : nearest, lines[0] ?? edit.line)
  }

  #snippet(text: string, anchors: readonly number[]): string {
    const lines = text.split("\n")
    const selected = new Set<number>()
    for (const anchor of anchors) {
      for (let line = Math.max(1, anchor - 2); line <= Math.min(lines.length, anchor + 2); line += 1) selected.add(line)
    }
    const ordered = [...selected].sort((left, right) => left - right).slice(0, 80)
    return ordered.map((line, at) => `${at > 0 && line > (ordered[at - 1] as number) + 1 ? "…\n" : ""}${line}\t${lines[line - 1] as string}`).join("\n")
  }
}

class PinFile extends FileTool {
  readonly definition: ToolDefinition = {
    name: "pin_file",
    description: "Read one workspace file into graph memory as a typed Payload.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the workspace." },
        mediaType: { type: "string", description: "Optional explicit media type; otherwise the workspace boundary policy applies." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json): Promise<Content> {
    const input = this.input(args, ["path", "mediaType"])
    const path = this.path(input)
    const mediaType = input["mediaType"]
    if (mediaType !== undefined && (typeof mediaType !== "string" || mediaType === "")) throw new Error("pin_file.mediaType must be a non-empty string")
    const source = this.files.read(path)
    if (source.kind !== "file") throw new Error(`${path} is not a file`)
    const node: FileNode = mediaType === undefined ? source : { ...source, mediaType }
    const root = this.graph.capture(node, "world")
    return [{ kind: "json", value: { ok: true, path, mediaType: node.mediaType, size: node.size, bindings: [path] } }, { kind: "block", block: root }]
  }
}

class PinTree extends FileTool {
  readonly definition: ToolDefinition = {
    name: "pin_tree",
    description: "Read one workspace directory into graph memory as a nested Tree of typed Payloads.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Directory path relative to the workspace." } },
      required: ["path"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json): Promise<Content> {
    const input = this.input(args, ["path"])
    const path = this.path(input)
    const node = this.files.read(path)
    if (node.kind !== "tree") throw new Error(`${path} is not a directory`)
    const root = this.graph.capture(node, "world")
    return [{ kind: "json", value: { ok: true, path, kind: "tree", bindings: [path] } }, { kind: "block", block: root }]
  }
}

class WriteFile extends FileTool {
  readonly definition: ToolDefinition = {
    name: "write_file",
    description: "Write one workspace file in one gesture. text is the complete UTF-8 content of the file, written directly — no prior store; from instead names an exact visible Payload or text Block to project. Exactly one of text and from. Either way the written value is admitted through FileGraph and returned as one immutable graph value bound to its path.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Destination path relative to the workspace." },
        text: { type: "string", description: "Complete UTF-8 file content; exclusive with from." },
        from: { type: "string", description: "Exact visible Payload or text Block address; exclusive with text." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json, _signal?: AbortSignal, invocation?: ToolInvocation): Promise<Content> {
    const input = this.input(args, ["path", "text", "from"])
    const path = this.path(input)
    const text = input["text"]
    if ((text === undefined) === (input["from"] === undefined)) throw new Error("write_file takes exactly one of text and from")
    if (text !== undefined) {
      if (typeof text !== "string") throw new Error("write_file.text must be a string")
      const bytes = new TextEncoder().encode(text)
      const node: FileNode = { kind: "file", mediaType: mediaTypeOf(path), size: bytes.length, chunks: () => [bytes] }
      this.files.write(path, node)
      const root = this.graph.capture(node, "world")
      return [{ kind: "json", value: { ok: true, path, mediaType: node.mediaType, size: node.size, bindings: [path] } }, { kind: "block", block: root }]
    }
    const root = this.address(input, invocation)
    const node = this.graph.project(root)
    if (node.kind !== "file") throw new Error("write_file.from must name one Payload or text Block")
    this.files.write(path, node)
    return [{ kind: "json", value: { ok: true, path, mediaType: node.mediaType, size: node.size, bindings: [path] } }, { kind: "block", block: root }]
  }
}

class WriteTree extends FileTool {
  readonly definition: ToolDefinition = {
    name: "write_tree",
    description: "Write one visible nested Tree of Payloads to an empty workspace directory.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Destination directory relative to the workspace." },
        from: { type: "string", description: "Exact visible Tree address." },
      },
      required: ["path", "from"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json, _signal?: AbortSignal, invocation?: ToolInvocation): Promise<Content> {
    const input = this.input(args, ["path", "from"])
    const path = this.path(input)
    const root = this.address(input, invocation)
    const node = this.graph.project(root)
    if (node.kind !== "tree") throw new Error("write_tree.from must name one Tree")
    this.files.write(path, node)
    return [{ kind: "json", value: { ok: true, path, kind: "tree" } }, { kind: "block", block: root }]
  }
}

export class FileTools {
  readonly tools: readonly Tool[]

  constructor(options: FileToolsOptions) {
    this.tools = Object.freeze([
      new ReadFile(options),
      new EditFile(options),
      new PinFile(options),
      new PinTree(options),
      new WriteFile(options),
      new WriteTree(options),
    ])
  }
}
