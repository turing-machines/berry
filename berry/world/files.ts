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
    description: "Write one visible Payload or text Block to a workspace file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Destination path relative to the workspace." },
        from: { type: "string", description: "Exact visible Payload or text Block address." },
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
    if (node.kind !== "file") throw new Error("write_file.from must name one Payload or text Block")
    this.files.write(path, node)
    return [{ kind: "json", value: { ok: true, path, mediaType: node.mediaType, size: node.size } }, { kind: "block", block: root }]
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
      new PinFile(options),
      new PinTree(options),
      new WriteFile(options),
      new WriteTree(options),
    ])
  }
}
