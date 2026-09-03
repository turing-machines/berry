import type { Address } from "../memory/address.ts"
import type { Content, Provenance } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { Tree } from "../memory/tree.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { ToolRequest } from "../processor/port.ts"
import type { Tool } from "./tool.ts"
import { toolArguments } from "./tool.ts"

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
  ".cjs": "text/javascript",
  ".cts": "text/typescript",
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
  ".mjs": "text/javascript",
  ".mts": "text/typescript",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".mpeg": "video/mpeg",
  ".oga": "audio/ogg",
  ".ogg": "audio/ogg",
  ".ogv": "video/ogg",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".py": "text/x-python",
  ".sh": "text/x-shellscript",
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

/** THE BYTE FACE of one immutable value — the one reading a program
 * launch, stdin and file egress share: a Payload's whole bytes; an
 * all-text data block's encoded join; any output's spoken words (a previous
 * top-level answer and a terminal child are equally standing values).
 * Anything else has no byte face. */
export const valueBytes = (memory: Memory, address: Address): Uint8Array | undefined => {
  const block = memory.get(address)
  if (block === undefined) return undefined
  if (block.body.kind === "bytes") return Payload.open(memory, address).bytes()
  const content = block.body.kind === "data" || block.body.kind === "output" ? block.content : undefined
  if (content === undefined || !content.every((part) => part.kind === "text")) return undefined
  return new TextEncoder().encode(content.map((part) => part.kind === "text" ? part.text : "").join(""))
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

  read(node: FileNode, provenance: Provenance = "world"): Address {
    this.#validate(node)
    return this.#read(node, provenance)
  }

  #read(node: FileNode, provenance: Provenance): Address {
    if (node.kind === "file") {
      const payload = Payload.fromPieces(this.#memory, node.chunks(), node.mediaType, provenance)
      if (payload.size !== node.size) throw new Error(`file changed while entering graph memory: expected ${node.size} bytes, read ${payload.size}`)
      return payload.descriptor
    }
    const entries = node.entries.map((entry) => {
      return { label: entry.label, address: this.#read(entry.node, provenance) }
    })
    return new Tree(entries).write(this.#memory, provenance)
  }

  async readStream(pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, mediaType: string, provenance: Provenance = "world"): Promise<Payload> {
    if (mediaType === "") throw new Error("file mediaType must not be empty")
    return Payload.write(this.#memory, pieces, mediaType, provenance)
  }

  readPaths(files: readonly PathFile[], provenance: Provenance = "process"): Address {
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
    return this.read(this.#node(root), provenance)
  }

  write(root: Address): FileNode {
    const block = this.#memory.get(root)
    if (block === undefined) throw new Error(`file graph does not stand: ${root}`)
    const tree = Tree.of(block)
    if (tree !== undefined) {
      return {
        kind: "tree",
        entries: tree.entries.map((entry) => ({ label: entry.label, node: this.write(entry.address) })),
      }
    }
    if (block.body.kind === "bytes") {
      const payload = Payload.open(this.#memory, root)
      return { kind: "file", mediaType: payload.mediaType, size: payload.size, chunks: () => payload.chunks() }
    }
    throw new Error(`${root} is neither a Payload nor a Tree of file values`)
  }

  /** THE FILE FACE of one value for write_file/from — one law with the
   * byte face (valueBytes): a Payload is a file under its own declared
   * media (streamed); an all-text data block or any output's
   * words encode under the destination's inferred media; a Tree keeps
   * the write_directory road. */
  fileValue(root: Address, mediaType: string): Extract<FileNode, { kind: "file" }> {
    const block = this.#memory.get(root)
    if (block?.body.kind === "bytes") {
      const node = this.write(root)
      if (node.kind === "file") return node
    }
    const bytes = valueBytes(this.#memory, root)
    if (bytes !== undefined) return { kind: "file", mediaType, size: bytes.length, chunks: () => [bytes] }
    throw new Error("write_file.from must name one byte or textual value — a Payload, an all-text data block, or an output's words; a Tree writes through write_directory")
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

type FileToolsOptions = Readonly<{
  files: FilePort
  graph: FileGraph
  /** The registry's concealment over what a read admits: a live endpoint
   * in a token file reads as its marker, the same law a stream frame obeys. */
  conceal?: (text: string) => string
}>

/** One external node as the record may hold it: every textual file's
 * bytes pass the concealment; other bytes and the tree's shape stay. */
export const concealedNode = (node: FileNode, conceal: ((text: string) => string) | undefined): FileNode => {
  if (conceal === undefined) return node
  if (node.kind === "tree") return { kind: "tree", entries: node.entries.map((entry) => ({ label: entry.label, node: concealedNode(entry.node, conceal) })) }
  if (!Payload.readsAsText(node.mediaType, () => node.chunks())) return node
  const bytes = Buffer.concat([...node.chunks()])
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return node
  }
  const shown = conceal(text)
  if (shown === text) return node
  const concealed = new TextEncoder().encode(shown)
  return { kind: "file", mediaType: node.mediaType, size: concealed.length, chunks: () => [concealed] }
}

abstract class FileTool implements Tool {
  abstract readonly definition: ToolDefinition
  readonly files: FilePort
  readonly graph: FileGraph
  readonly conceal: ((text: string) => string) | undefined

  constructor(options: FileToolsOptions) {
    this.files = options.files
    this.graph = options.graph
    this.conceal = options.conceal
  }

  abstract invoke(args: Json, signal?: AbortSignal, invocation?: ToolRequest): Promise<Content>

  path(fields: Readonly<Record<string, Json>>): string {
    const path = fields["path"]
    if (typeof path !== "string" || path === "") throw new Error(`${this.definition.name}.path must be a non-empty string`)
    return path
  }

  address(fields: Readonly<Record<string, Json>>, invocation?: ToolRequest): Address {
    const from = fields["from"]
    if (typeof from !== "string" || from === "") throw new Error(`${this.definition.name}.from must be one visible address`)
    const address = invocation?.references.get(from)
    if (address === undefined) throw new Error(`${this.definition.name}.from is not one visible address`)
    return address
  }
}

/** THE PRESENTATION ROAD, named at the moment it matters: a page the
 * operator should SEE presents through the machine's own door — the
 * model declares the value's address under a surface in its chat words
 * and the eye lifts it (ui.md teaches the grammar). A model without
 * these words once built a local HTTP server, hunted a headless Chrome
 * and installed playwright to show one written page. */
const LISTED_FILES = 200

/** THE SHAPE OF AN ADMITTED TREE, stated on its receipt: every file as the
 * relative path `load` reads under the binding, sorted, bounded, with the
 * full count — so a Tree is never descended by a second read or an `ls`
 * (a live model spent four calls learning one skill's four files). */
const treeFiles = (node: FileNode): Readonly<{ files: readonly string[]; fileCount: number; bytes: number }> => {
  const files: string[] = []
  let bytes = 0
  const walk = (held: FileNode, prefix: string): void => {
    if (held.kind === "file") {
      files.push(prefix)
      bytes += held.size
      return
    }
    for (const entry of held.entries) walk(entry.node, prefix === "" ? entry.label : `${prefix}/${entry.label}`)
  }
  walk(node, "")
  // bytes is the gauge of what the admission cost: a whole tree enters memory
  return { files: files.slice(0, LISTED_FILES), fileCount: files.length, bytes }
}

/** THE INSTALLATION LAW, stated on the admission of a skill Tree: admitted
 * is not installed, and the binding is the operator's act (a live model
 * wrote "installed" over a workspace copy; the teaching then forbade the
 * word in four sentences). */
const skillRoad = (node: FileNode, path: string): Content => {
  if (node.kind !== "tree" || !node.entries.some((entry) => entry.label === "SKILL.md" && entry.node.kind === "file")) return []
  return [{ kind: "text", text: `[admitted, not installed: this skill Tree stands in memory and its guidance reads with load {"from":"${path}/SKILL.md"}; a durable namespace binding is the operator's act — Install on this Tree in the glass, or POST /install with a label and this Tree's address — and until namespace names that label, nothing is installed]` }]
}

/** THE PRESENTED NAME: the Markdown link that places this value in the
 * model's words, spelled by the receipt so it is copied and never composed
 * (a live model pasted the teaching's placeholder "exact visible
 * designation" as its link target). An image takes the image form. */
const linkOf = (path: string, value: Address, mediaType?: string): string => {
  const name = path.split("/").filter((held) => held !== "").at(-1) ?? path
  return `${mediaType?.startsWith("image/") === true ? "!" : ""}[${name}](#${value.digest})`
}

const presentationRoad = (node: FileNode, value: Address): Content => {
  const presents = node.kind === "file"
    ? node.mediaType === "text/html"
    : node.entries.some((entry) => entry.label === "index.html")
  if (!presents) return []
  const face = node.kind === "tree" ? "index.html and its relative assets" : "the page live in a sandbox"
  return [{ kind: "text", text: `a face road stands for this value: \`\`\`ui {"surface":{"name":"<name>","from":"#${value.digest}"}}\`\`\` spoken in your words presents it live through the machine's own /view door (${face}) — only when the operator should see this page itself; a file written for another program's server needs no declaration. Choose only the name and keep the prepared designation exact: it names the returned Payload or Tree itself, never this result receipt or a mutable path; do not fetch it, rasterize it, install a browser, or hand out a loopback URL. The declaration requests presentation and is not its own success receipt.` }]
}

class ReadFile extends FileTool {
  readonly definition: ToolDefinition = {
    name: "read_file",
    resource: "computer",
    description: "Read one workspace file at this call's own observation boundary into graph memory as an immutable media-agnostic typed Payload. Acts on the computer requested in one completion run in the order written, so a sibling command written before this read runs first and this read sees its file. This is the workspace-to-Memory direction and the only file gesture that admits bytes already created or changed by bash, run, spawn, or another outside program; write_file is the inverse direction and never reads an existing destination. Text returns a bounded 1-indexed line-number preview; those numbers are navigation metadata, not file content. A supported model carrier may also present the declared media modality; every other medium remains an exact opaque Payload. offset and limit are counted in lines; the receipt states offset, lines, total and next — the line the next page starts at, null when this page reached the end — and read_file with offset next continues the same file (an unchanged file lands on the same address, so a second read appends no new value). The page stands in this result as its text: read it here and answer from it; load restores a folded value and never pages a file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace." },
        offset: { type: "integer", minimum: 1, description: "First line to return; defaults to 1." },
        limit: { type: "integer", minimum: 1, maximum: 2000, description: "Maximum lines to return; defaults to 2000, within the preview's 64 KiB." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json): Promise<Content> {
    const fields = toolArguments(this.definition, args)
    const path = this.path(fields)
    const offset = fields["offset"] ?? 1
    const limit = fields["limit"] ?? 2000
    if (!Number.isSafeInteger(offset) || (offset as number) < 1) throw new Error("read_file.offset must be a positive integer")
    if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 2000) throw new Error("read_file.limit must be an integer from 1 through 2000")
    const node = concealedNode(this.files.read(path), this.conceal)
    if (node.kind !== "file") throw new Error(`${path} is not a file`)
    const root = this.graph.read(node, "world")
    const loaded = this.graph.write(root)
    if (loaded.kind !== "file") throw new Error("read_file did not produce one file")
    const binding = { kind: "block" as const, block: root }
    const result = (state: Readonly<Record<string, Json>>, preview?: string): Content => [
      ...(preview === undefined ? [] : [{ kind: "text" as const, text: preview }]),
      // THE BINDINGS LAW (§7): the declaration's suffix is exactly its
      // typed values, so the face road speaks BEFORE the receipt — a text
      // after the value once broke the suffix and every HTML file lost its
      // path as a designation
      ...presentationRoad(loaded, root),
      { kind: "json", value: { ok: true, path, mediaType: loaded.mediaType, size: loaded.size, ...state, link: linkOf(path, root, loaded.mediaType), bindings: [path] } },
      binding,
    ]
    // text by its bytes, not its name: an extensionless script or Makefile previews too
    const textual = Payload.readsAsText(loaded.mediaType, () => loaded.chunks())
    if (!textual || loaded.size > READ_FILE_BYTES) {
      return result(textual
        ? { preview: false, reason: `text preview is bounded to ${READ_FILE_BYTES} bytes; load the returned value by offset` }
        : {})
    }

    const selected: string[] = []
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let pending = ""
    let total = 0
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
      for (const chunk of loaded.chunks()) {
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
      return result({
        preview: false,
        reason: `declared text is not valid UTF-8 (${error instanceof Error ? error.message : "decode failed"})`,
      })
    }
    if (pending !== "") line(pending)
    if (total > 0 && (offset as number) > total) throw new Error(`read_file.offset ${(offset as number)} is past the end of ${path} (${total} lines)`)
    const next = (offset as number) - 1 + selected.length < total ? (offset as number) + selected.length : null
    return result({ offset, lines: selected.length, total, next }, total === 0 ? "(empty file)" : selected.join("\n"))
  }
}

/** THE ANCHOR LADDER: an edit's old text is found exactly, then with line
 * endings normalized, then line by line with trailing whitespace ignored,
 * then with every line's indentation ignored (the replacement re-indented
 * to the file's own), then with typographic quotes, dashes and spaces read
 * as their ASCII kin — the passes git apply, Codex's patch and Gemini's
 * editor converged on — and never further: no edit-distance guess, no
 * model repair. Every non-exact match is stated on the receipt. */
type MatchPass = "exact" | "line endings" | "trailing whitespace" | "indentation" | "punctuation"

type EditAsk =
  | Readonly<{ kind: "replace"; old: string; replacement: string; all: boolean; expect?: number }>
  | Readonly<{ kind: "insert"; after: number; text: string }>

/** One site an edit lands on: a character span of the ORIGINAL text and the
 * text that replaces it. */
type Site = Readonly<{ start: number; end: number; text: string }>

type Located = Readonly<{ sites: readonly Site[]; matched: MatchPass | "insert"; standing?: true; standingLine?: number }>

const PASSES: readonly MatchPass[] = ["trailing whitespace", "indentation", "punctuation"]

const CLIP_MARKER = /… \[\+\d+ chars\]/

/** Typographic punctuation read as its ASCII kin (Codex's fourth pass). */
const asciiKin = (text: string): string => text
  .replace(/[‐-―−]/g, "-")
  .replace(/[‘-‛]/g, "'")
  .replace(/[“-‟]/g, '"')
  .replace(/[  -​  　]/g, " ")

const lineForm = (line: string, pass: MatchPass): string => {
  if (pass === "trailing whitespace") return line.replace(/\s+$/, "")
  if (pass === "indentation") return line.trim()
  return asciiKin(line).trim()
}

const indentOf = (line: string): string => /^[ \t]*/.exec(line)?.[0] ?? ""

/** The replacement re-based onto the file's indentation: the delta between
 * the file's first matched line and the old's first line, applied to every
 * replacement line (Roo's and Gemini's preservation of the file's style). */
const reindent = (replacement: string, fileIndent: string, oldIndent: string): string => {
  if (fileIndent === oldIndent) return replacement
  return replacement.split("\n").map((line, at, lines) => {
    if (line === "" && at === lines.length - 1) return line
    if (line.startsWith(oldIndent)) return fileIndent + line.slice(oldIndent.length)
    const own = indentOf(line)
    return fileIndent.length >= oldIndent.length ? fileIndent.slice(0, fileIndent.length - oldIndent.length) + line : line.slice(Math.min(own.length, oldIndent.length - fileIndent.length))
  }).join("\n")
}

/** How much of the old text a window of the file holds: the share of the
 * old's character bigrams found in the window — containment, so a line
 * that carries the old inside a longer statement scores above a line
 * that merely resembles it; deterministic, no threshold tuning. */
const similarity = (left: string, right: string): number => {
  const bigrams = (text: string): Map<string, number> => {
    const out = new Map<string, number>()
    for (let at = 0; at + 1 < text.length; at += 1) {
      const key = text.slice(at, at + 2)
      out.set(key, (out.get(key) ?? 0) + 1)
    }
    return out
  }
  const a = bigrams(left)
  const b = bigrams(right)
  if (a.size === 0 && b.size === 0) return left === right ? 1 : 0
  let shared = 0
  let total = 0
  for (const [key, count] of a) {
    shared += Math.min(count, b.get(key) ?? 0)
    total += count
  }
  return total === 0 ? 0 : shared / total
}

/** A workspace edit is a finite exact transformation. The mutable file is
 * changed only after every precondition holds; the resulting value crosses
 * the same FileGraph seam as every other file ingress (§5, §10). */
class EditFile extends FileTool {
  readonly definition: ToolDefinition = {
    name: "edit_file",
    resource: "computer",
    description: "Edit one UTF-8 workspace file by exact text replacements and line insertions, all at once or not at all. Each edit names its old text — found exactly, or up to line endings, trailing whitespace, indentation (the replacement is re-indented to the file's) or typographic punctuation, and the receipt states which — or names the line to insert after (0 for the beginning). old must name exactly one site unless all is true; expect asserts the site count; every edit is located in the file as it stands before the call, so the order of edits never matters and two edits naming overlapping characters are refused together. The receipt shows every changed site with line numbers, and an edit whose new text already stands where old is absent is reported standing, not refused. Line numbers in read_file output are navigation metadata and must not be copied into old; a line the preview clipped is read whole with load. Every earlier version of the file stands in the record under the receipt that admitted or wrote it — write_file {path, from: <that value>} restores it. The complete resulting file is returned as one immutable graph value.",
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
              old: { type: "string", description: "Exact non-empty text currently in the file; exclusive with after." },
              new: { type: "string", description: "Replacement text (an empty value deletes the match), or the text to insert after the named line." },
              all: { type: "boolean", description: "Replace every site old names instead of requiring one." },
              expect: { type: "integer", minimum: 1, description: "Require exactly this many sites." },
              after: { type: "integer", minimum: 0, description: "Insert new after this 1-based line; 0 inserts at the beginning. Exclusive with old, all and expect." },
            },
            required: ["new"],
            additionalProperties: false,
          },
        },
      },
      required: ["path", "edits"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json): Promise<Content> {
    const fields = toolArguments(this.definition, args)
    const path = this.path(fields)
    const asks = this.#asks(fields["edits"])
    const source = this.files.read(path)
    if (source.kind !== "file") throw new Error(`${path} is not a file`)
    if (source.size > READ_FILE_BYTES) throw new Error(`edit_file is bounded to ${READ_FILE_BYTES} bytes; use computer for a larger transformation`)

    const text = this.#text(source)
    const lines = text.split("\n")
    const located = asks.map((ask, at) => ask.kind === "insert" ? this.#insertion(text, lines, ask, at, asks.length) : this.#locate(text, lines, ask, at, asks.length))
    // THE ORIGINAL POSITIONS: every site is a span of the text as it stood,
    // so no edit consumes another's anchor (a batch once renamed every
    // `kpiMemSub` first and its fourth edit found no `kpiMemSub2` left)
    const placed = located.flatMap((held, at) => held.sites.map((site) => ({ site, at })))
      .sort((left, right) => left.site.start - right.site.start || left.site.end - right.site.end)
    for (let index = 1; index < placed.length; index += 1) {
      const prior = placed[index - 1] as (typeof placed)[number]
      const next = placed[index] as (typeof placed)[number]
      const touching = next.site.start < prior.site.end || (next.site.start === prior.site.start && prior.site.start === prior.site.end && next.site.start === next.site.end)
      if (touching && prior.at !== next.at) {
        const line = this.#lineAt(text, next.site.start)
        throw new Error(`edit ${prior.at + 1} and edit ${next.at + 1} overlap at line ${line}: their old texts name the same characters — one is part of the other; make each old distinct (a whole word or line) or apply them in separate calls; file unchanged`)
      }
      if (touching) throw new Error(`edit ${next.at + 1} names overlapping sites at line ${this.#lineAt(text, next.site.start)}; file unchanged`)
    }
    let result = text
    const finalStarts: number[][] = asks.map(() => [])
    let delta = 0
    for (const { site, at } of placed) {
      const start = site.start + delta
      result = result.slice(0, start) + site.text + result.slice(site.end + delta)
      delta += site.text.length - (site.end - site.start)
      ;(finalStarts[at] as number[]).push(start)
    }
    const changed = result !== text
    const bytes = new TextEncoder().encode(result)
    const node: FileNode = { kind: "file", mediaType: source.mediaType, size: bytes.length, chunks: () => [bytes] }
    const root = this.graph.read(node, "world")
    if (changed) this.files.write(path, this.graph.write(root))
    // THE RECEIPT SHOWS EVERY SITE: each edit reports every line it changed,
    // and the snippet covers them all (a receipt once showed one of two
    // renamed sites, and the model's next three edits assumed the other's
    // old text still stood)
    const reports = located.map((held, at) => {
      const at_lines = held.standing === true
        ? [held.standingLine as number]
        : (finalStarts[at] as number[]).map((start) => this.#lineAt(result, start))
      return {
        lines: at_lines,
        replacements: held.standing === true ? 0 : held.sites.length,
        ...(held.matched === "exact" || held.matched === "insert" ? {} : { matched: held.matched }),
        ...(held.standing === true ? { standing: true } : {}),
      }
    })
    const anchors = reports.flatMap((report) => report.lines)
    return [
      { kind: "text", text: this.#snippet(result, anchors) },
      ...presentationRoad(node, root),
      { kind: "json", value: { ok: true, path, mediaType: node.mediaType, size: node.size, edits: reports, noop: !changed, link: linkOf(path, root, node.mediaType), bindings: [path] } },
      { kind: "block", block: root },
    ]
  }

  #asks(value: Json | undefined): readonly EditAsk[] {
    if (!Array.isArray(value) || value.length === 0) throw new Error("edit_file.edits must be a non-empty array")
    return value.map((held, at): EditAsk => {
      if (!CanonicalCodec.isRecord(held)) throw new Error(`edit_file edit ${at + 1} must be an object`)
      if (Object.keys(held).some((key) => !["old", "new", "all", "expect", "after"].includes(key))) throw new Error(`edit_file edit ${at + 1} has an unknown argument`)
      const replacement = held["new"]
      if (typeof replacement !== "string") throw new Error(`edit_file edit ${at + 1}.new must be text`)
      const after = held["after"]
      if (after !== undefined) {
        if (held["old"] !== undefined || held["all"] !== undefined || held["expect"] !== undefined) throw new Error(`edit_file edit ${at + 1} inserts after a line: drop old, all and expect`)
        if (!Number.isSafeInteger(after) || (after as number) < 0) throw new Error(`edit_file edit ${at + 1}.after must be a line number, 0 for the beginning`)
        if (replacement === "") throw new Error(`edit_file edit ${at + 1} inserts nothing: new must be non-empty`)
        return { kind: "insert", after: after as number, text: replacement }
      }
      const old = held["old"]
      const all = held["all"]
      const expect = held["expect"]
      if (typeof old !== "string" || old === "") throw new Error(`edit_file edit ${at + 1} names no text: old is the exact text to replace, or after the line to insert behind`)
      if (all !== undefined && typeof all !== "boolean") throw new Error(`edit_file edit ${at + 1}.all must be boolean`)
      if (expect !== undefined && (!Number.isSafeInteger(expect) || (expect as number) < 1)) throw new Error(`edit_file edit ${at + 1}.expect must be a positive integer`)
      return { kind: "replace", old, replacement, all: all === true, ...(expect === undefined ? {} : { expect: expect as number }) }
    })
  }

  #insertion(text: string, lines: readonly string[], ask: Extract<EditAsk, { kind: "insert" }>, at: number, count: number): Located {
    const prefix = count === 1 ? "" : `edit ${at + 1}: `
    const total = text === "" ? 0 : lines.length - (text.endsWith("\n") ? 1 : 0)
    if (ask.after > total) throw new Error(`${prefix}after ${ask.after} is past the end: the file has ${total} lines; file unchanged`)
    let position = 0
    for (let line = 0; line < ask.after; line += 1) position = text.indexOf("\n", position) + 1
    if (ask.after > 0 && position === 0) position = text.length
    const body = ask.text.endsWith("\n") ? ask.text : `${ask.text}\n`
    // inserting after the last line of a file without a final newline
    const head = ask.after === total && ask.after > 0 && !text.endsWith("\n") ? "\n" : ""
    return { sites: [{ start: position, end: position, text: `${head}${body}` }], matched: "insert" }
  }

  /** The anchor ladder over one old text: the first pass with a site wins;
   * uniqueness and `all` read that pass's sites. */
  #locate(text: string, lines: readonly string[], ask: Extract<EditAsk, { kind: "replace" }>, at: number, count: number): Located {
    const prefix = count === 1 ? "" : `edit ${at + 1}: `
    let pass: MatchPass = "exact"
    let sites: Site[] = this.#offsets(text, ask.old).map((start) => ({ start, end: start + ask.old.length, text: ask.replacement }))
    if (sites.length === 0 && ask.old.includes("\r")) {
      pass = "line endings"
      const old = ask.old.replace(/\r\n?/g, "\n")
      sites = this.#offsets(text, old).map((start) => ({ start, end: start + old.length, text: ask.replacement }))
    }
    if (sites.length === 0) {
      for (const candidate of PASSES) {
        sites = this.#lineSites(text, lines, ask, candidate)
        if (sites.length > 0) {
          pass = candidate
          break
        }
      }
    }
    if (sites.length === 0) {
      // THE STANDING EDIT: the new text already stands where the old is
      // absent — the edit was made, and the receipt says so instead of
      // refusing (a model re-sent an edit after its own batch was discarded)
      const standing = ask.replacement.trim() === "" ? [] : this.#offsets(text, ask.replacement)
      if (standing.length === 1) return { sites: [], matched: "exact", standing: true, standingLine: this.#lineAt(text, standing[0] as number) }
      throw new Error(`${prefix}${this.#absence(lines, ask.old)}; file unchanged`)
    }
    if (ask.expect !== undefined && sites.length !== ask.expect) {
      throw new Error(`${prefix}old text occurs ${sites.length} times, expected ${ask.expect}; file unchanged`)
    }
    if (!ask.all && sites.length !== 1) {
      const shown = sites.slice(0, 6).map((site) => {
        const line = this.#lineAt(text, site.start)
        return `${line}\t${lines[line - 1] ?? ""}`
      }).join("\n")
      throw new Error(`${prefix}old text occurs ${sites.length} times at lines ${sites.slice(0, 10).map((site) => this.#lineAt(text, site.start)).join(", ")}:\n${shown}\nextend old with a neighbouring line to name one site, or set all true to change every site listed — the receipt then shows each; file unchanged`)
    }
    return { sites, matched: pass }
  }

  /** Line-by-line sites under one pass: every old line equals its file line
   * under the pass's form; the site is the whole span of those lines, and
   * the replacement takes the file's indentation. */
  #lineSites(text: string, lines: readonly string[], ask: Extract<EditAsk, { kind: "replace" }>, pass: MatchPass): Site[] {
    const wanted = ask.old.replace(/\r\n?/g, "\n").split("\n")
    const trailing = wanted.length > 1 && wanted[wanted.length - 1] === ""
    if (trailing) wanted.pop()
    if (wanted.length === 0 || wanted.length > 200) return []
    const forms = wanted.map((line) => lineForm(line, pass))
    if (forms.every((line) => line === "")) return []
    const starts: number[] = []
    let offset = 0
    for (const line of lines) {
      starts.push(offset)
      offset += line.length + 1
    }
    const sites: Site[] = []
    for (let at = 0; at + wanted.length <= lines.length; at += 1) {
      let matches = true
      for (let k = 0; k < wanted.length; k += 1) {
        if (lineForm(lines[at + k] as string, pass) !== forms[k]) {
          matches = false
          break
        }
      }
      if (!matches) continue
      const start = starts[at] as number
      const lastLine = lines[at + wanted.length - 1] as string
      const lastStart = starts[at + wanted.length - 1] as number
      const end = trailing && lastStart + lastLine.length < text.length ? lastStart + lastLine.length + 1 : lastStart + lastLine.length
      const replacement = pass === "trailing whitespace" ? ask.replacement : reindent(ask.replacement, indentOf(lines[at] as string), indentOf(wanted[0] as string))
      sites.push({ start, end, text: replacement })
      at += wanted.length - 1
    }
    return sites
  }

  /** Why an old text is absent, with the mending act: the preview gutter,
   * the preview's clip marker, or the closest lines the file does hold. */
  #absence(lines: readonly string[], old: string): string {
    if (/^\s*\d+\t/m.test(old)) return 'old text does not occur — old carries read_file line-number metadata ("N<TAB>…"); the numbers are navigation, not file content: copy the text after the tab'
    if (CLIP_MARKER.test(old)) return "old text does not occur — old carries the preview's clip marker; that line is longer than the preview shows: load the file's value at that line reads it whole, then copy the exact characters"
    const wanted = old.split("\n").map((line) => line.trim()).filter((line, at, held) => !(line === "" && (at === 0 || at === held.length - 1)))
    if (wanted.length === 0 || wanted.length > 40) return "old text does not occur"
    const span = wanted.length
    const target = wanted.join("\n")
    let best = { score: 0, at: 0 }
    for (let at = 0; at + span <= lines.length; at += 1) {
      const window = lines.slice(at, at + span).map((line) => line.trim()).join("\n")
      const score = similarity(target, window)
      if (score > best.score) best = { score, at }
    }
    if (best.score < 0.5) return "old text does not occur"
    const from = best.at + 1
    const to = best.at + span
    const quoted = lines.slice(best.at, best.at + span).map((line, k) => `${from + k}\t${line}`).join("\n")
    return `old text does not occur; the closest lines are ${from === to ? `line ${from}` : `lines ${from}–${to}`} (they hold ${Math.min(99, Math.round(best.score * 100))}% of old's text) — copy them exactly:\n${quoted}\n`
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
      throw new Error(`edit_file edits UTF-8 text; read_file returns binary files as typed Payloads (${error instanceof Error ? error.message : "decode failed"})`)
    }
    if (size !== node.size) throw new Error(`file changed while being edited: expected ${node.size} bytes, read ${size}`)
    return text
  }

  #offsets(text: string, value: string): readonly number[] {
    const offsets: number[] = []
    for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) offsets.push(at)
    return offsets
  }

  #lineAt(text: string, offset: number): number {
    let line = 1
    for (let at = text.indexOf("\n"); at >= 0 && at < offset; at = text.indexOf("\n", at + 1)) line += 1
    return line
  }

  #snippet(text: string, anchors: readonly number[]): string {
    const lines = text.split("\n")
    const selected = new Set<number>()
    for (const anchor of anchors.slice(0, 12)) {
      for (let line = Math.max(1, anchor - 2); line <= Math.min(lines.length, anchor + 2); line += 1) selected.add(line)
    }
    const ordered = [...selected].sort((left, right) => left - right).slice(0, 80)
    return ordered.map((line, at) => `${at > 0 && line > (ordered[at - 1] as number) + 1 ? "…\n" : ""}${line}\t${lines[line - 1] as string}`).join("\n")
  }
}

class ReadDirectory extends FileTool {
  readonly definition: ToolDefinition = {
    name: "read_directory",
    resource: "computer",
    description: "Read one complete workspace directory at this call's own observation boundary into graph memory as a nested Tree of immutable typed Payloads. The receipt lists the Tree's files as relative paths (bounded, with the full count): load {\"from\":\"<path>/<file>\"} reads one, so the admitted Tree is never descended by a second read_directory or an ls. Acts on the computer requested in one completion run in the order written: a sibling creator written first has run when this read begins.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Directory path relative to the workspace." } },
      required: ["path"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json): Promise<Content> {
    const fields = toolArguments(this.definition, args)
    const path = this.path(fields)
    const node = concealedNode(this.files.read(path), this.conceal)
    if (node.kind !== "tree") throw new Error(`${path} is not a directory`)
    const root = this.graph.read(node, "world")
    return [...presentationRoad(node, root), ...skillRoad(node, path), { kind: "json", value: { ok: true, path, kind: "tree", ...treeFiles(node), link: linkOf(path, root), bindings: [path] } }, { kind: "block", block: root }]
  }
}

class WriteFile extends FileTool {
  readonly definition: ToolDefinition = {
    name: "write_file",
    resource: "computer",
    description: "Write one graph value or complete new text outward to a workspace file in one gesture. It never reads bytes already present at path: if bash, run, spawn, or another outside program created the desired file, use read_file to admit that file instead. When the content already stands — especially as a previous model answer — call write_file directly with that output's leading # address in from; never copy it through store or text first. text is complete new UTF-8 content, admitted to memory before the external write. from instead names an exact visible Payload, all-text data block, or output whose words become the file. Exactly one of text and from. The written value is returned as one immutable graph value bound to its path.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Destination path relative to the workspace." },
        text: { type: "string", description: "Complete UTF-8 file content; exclusive with from." },
        from: { type: "string", description: "Exact visible address of one byte or textual value: a Payload's bytes verbatim, or the complete text of an all-text data block or any model output — including a previous top-level answer. Use that output's leading # address directly; the record's content reaches the file without store or a re-typed copy. Exclusive with text." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  }

  async invoke(args: Json, _signal?: AbortSignal, invocation?: ToolRequest): Promise<Content> {
    const fields = toolArguments(this.definition, args)
    const path = this.path(fields)
    const text = fields["text"]
    if ((text === undefined) === (fields["from"] === undefined)) throw new Error("write_file takes exactly one of text and from: drop from to write the text you wrote (an empty from names nothing), or drop text and name one visible value in from")
    let root: Address
    if (text !== undefined) {
      if (typeof text !== "string") throw new Error("write_file.text must be a string")
      const bytes = new TextEncoder().encode(text)
      root = this.graph.read({ kind: "file", mediaType: mediaTypeOf(path), size: bytes.length, chunks: () => [bytes] }, "world")
    } else {
      // THE WRITTEN VALUE IS THE FILE'S OWN: the source's byte face
      // re-enters through the one ingress seam, so every road's receipt
      // binds a Payload whose load-face IS the file — identical bytes
      // land on the same address, and the source stays reachable as the
      // call record's typed edge.
      root = this.graph.read(this.graph.fileValue(this.address(fields, invocation), mediaTypeOf(path)), "world")
    }
    const node = this.graph.write(root)
    if (node.kind !== "file") throw new Error("write_file did not produce one file")
    // THE STANDING FILE: what the write replaced is a fact of its receipt —
    // `created`, or `replaced` with the size that stood — stated, never
    // refused (the market refuses to create over an existing path or gates
    // a write on a prior read; a fact costs no gesture and loses no evidence)
    const standing = this.#standing(path)
    this.files.write(path, node)
    return [...presentationRoad(node, root), { kind: "json", value: { ok: true, path, mediaType: node.mediaType, size: node.size, ...standing, link: linkOf(path, root, node.mediaType), bindings: [path] } }, { kind: "block", block: root }]
  }

  #standing(path: string): Readonly<{ created: true } | { replaced: Readonly<{ size: number }> }> {
    try {
      const node = this.files.read(path)
      return node.kind === "file" ? { replaced: { size: node.size } } : { created: true }
    } catch {
      return { created: true }
    }
  }
}

class WriteDirectory extends FileTool {
  readonly definition: ToolDefinition = {
    name: "write_directory",
    resource: "computer",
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

  async invoke(args: Json, _signal?: AbortSignal, invocation?: ToolRequest): Promise<Content> {
    const fields = toolArguments(this.definition, args)
    const path = this.path(fields)
    const root = this.address(fields, invocation)
    const node = this.graph.write(root)
    if (node.kind !== "tree") throw new Error("write_directory.from must name one Tree")
    this.files.write(path, node)
    return [...presentationRoad(node, root), { kind: "json", value: { ok: true, path, kind: "tree", ...treeFiles(node), link: linkOf(path, root), bindings: [path] } }, { kind: "block", block: root }]
  }
}

export class FileTools {
  readonly tools: readonly Tool[]

  constructor(options: FileToolsOptions) {
    this.tools = Object.freeze([
      new ReadFile(options),
      new WriteFile(options),
      new EditFile(options),
      new ReadDirectory(options),
      new WriteDirectory(options),
    ])
  }
}
