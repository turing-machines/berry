import { Address } from "../memory/address.ts"
import { edgeSet, type Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { Context, ToolDefinition } from "../processor/model.ts"
import { argumentObject, decodeArgument, exactArguments, type Tool } from "../processor/invocation.ts"

export type FileValue =
  | Readonly<{ kind: "file"; size: number; read(): Uint8Array }>
  | Readonly<{ kind: "directory"; entries: readonly Readonly<{ name: string; value: FileValue }>[] }>

/** The host filesystem boundary. Paths and mutable directory state stop here. */
export interface Files {
  read(path: string): FileValue | undefined
  write(path: string, value: FileValue): void
}

export type FileLimits = Readonly<{
  bytes: number
  entries: number
  depth: number
}>

type DirectoryEntry = Readonly<{ name: string; kind: FileValue["kind"]; edge: number }>
type Edit =
  | Readonly<{ kind: "replace"; old: string; replacement: string; all: boolean; expect?: number }>
  | Readonly<{ kind: "insert"; after: number; replacement: string }>
type Change = Readonly<{ start: number; end: number; replacement: string; edit: number }>

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true })
const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0
const fileValue = (bytes: Uint8Array): FileValue => Object.freeze({ kind: "file", size: bytes.length, read: () => bytes.slice() })

const fileBytes = (value: Extract<FileValue, { kind: "file" }>): Uint8Array => {
  const bytes = value.read()
  if (bytes.length !== value.size) throw new Error(`file changed while being observed: expected ${value.size} bytes, read ${bytes.length}`)
  return bytes
}

const pathArgument = (args: Readonly<Record<string, Json>>, name: string): string => {
  const path = args["path"]
  if (typeof path !== "string" || path === "") throw new Error(`${name}.path must be a non-empty string`)
  return path
}

const referenced = (memory: Memory, context: Context, value: Json | undefined, name: string): Address => {
  let address: Address
  try { address = Address.parse(typeof value === "string" ? value : "") } catch { throw new Error(`${name} must be an address`) }
  if (!context.addresses.includes(address.toString())) throw new Error(`${name} is not visible: ${address}`)
  if (memory.get(address) === undefined) throw new Error(`${name} does not stand: ${address}`)
  return address
}

const oneEdge = (argument: Block, name: string): Address => {
  if (argument.edges.length !== 1) throw new Error(`${name} argument must hold exactly one edge`)
  return argument.edges[0] as Address
}

const index = (edges: readonly Address[], address: Address): number => {
  const at = edges.findIndex((edge) => edge.equals(address))
  if (at < 0) throw new Error(`edge does not stand in canonical set: ${address}`)
  return at
}

const manifest = (value: FileValue, memory: Memory, limits: FileLimits, state = { bytes: 0, entries: 0 }, depth = 0): Address => {
  if (depth > limits.depth) throw new Error(`directory exceeds depth limit ${limits.depth}`)
  if (value.kind === "file") {
    state.bytes += value.size
    if (state.bytes > limits.bytes) throw new Error(`files exceed byte limit ${limits.bytes}`)
    return memory.append(fileBytes(value), [])
  }
  const ordered = [...value.entries].sort((left, right) => compare(left.name, right.name))
  const names = new Set<string>()
  const children = ordered.map(({ name, value: child }) => {
    if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) throw new Error(`directory name is not one segment: ${name}`)
    if (names.has(name)) throw new Error(`directory contains duplicate name: ${name}`)
    names.add(name)
    state.entries += 1
    if (state.entries > limits.entries) throw new Error(`directory exceeds entry limit ${limits.entries}`)
    return { name, kind: child.kind, address: manifest(child, memory, limits, state, depth + 1) }
  })
  const edges = edgeSet(children.map(({ address }) => address))
  const entries: readonly DirectoryEntry[] = children.map(({ name, kind, address }) => Object.freeze({ name, kind, edge: index(edges, address) }))
  return memory.append(encodeJson({ entries }), edges)
}

const directoryEntries = (memory: Memory, address: Address, limits: FileLimits, state = { bytes: 0, entries: 0 }, depth = 0): FileValue => {
  if (depth > limits.depth) throw new Error(`directory exceeds depth limit ${limits.depth}`)
  const block = memory.get(address)
  if (block === undefined) throw new Error(`directory value does not stand: ${address}`)
  const held = decodeJson(block.data())
  if (!isJsonObject(held) || Object.keys(held).length !== 1 || !Array.isArray(held["entries"])) throw new Error(`directory value is not a manifest: ${address}`)
  const used = new Set<number>()
  let prior: string | undefined
  const entries = held["entries"].map((value): Readonly<{ name: string; value: FileValue }> => {
    if (!isJsonObject(value) || Object.keys(value).some((key) => !["name", "kind", "edge"].includes(key)) || Object.keys(value).length !== 3) throw new Error("directory entry is not canonical")
    const name = value["name"]
    const kind = value["kind"]
    const edge = value["edge"]
    if (typeof name !== "string" || name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) throw new Error("directory entry name is not one segment")
    if (prior !== undefined && compare(prior, name) >= 0) throw new Error("directory entries are not uniquely sorted")
    prior = name
    if (kind !== "file" && kind !== "directory") throw new Error(`directory entry ${name} has invalid kind`)
    if (!Number.isSafeInteger(edge) || (edge as number) < 0 || (edge as number) >= block.edges.length) throw new Error(`directory entry ${name} has invalid edge`)
    used.add(edge as number)
    state.entries += 1
    if (state.entries > limits.entries) throw new Error(`directory exceeds entry limit ${limits.entries}`)
    const child = block.edges[edge as number] as Address
    if (kind === "directory") return Object.freeze({ name, value: directoryEntries(memory, child, limits, state, depth + 1) })
    const file = memory.get(child)
    if (file === undefined) throw new Error(`file value does not stand: ${child}`)
    const bytes = file.data()
    state.bytes += bytes.length
    if (state.bytes > limits.bytes) throw new Error(`files exceed byte limit ${limits.bytes}`)
    return Object.freeze({ name, value: fileValue(bytes) })
  })
  if (used.size !== block.edges.length) throw new Error("directory manifest has an unused edge")
  return Object.freeze({ kind: "directory", entries: Object.freeze(entries) })
}

const sourceArgument = (memory: Memory, context: Context, args: Readonly<Record<string, Json>>, name: string, extra: Readonly<Record<string, Json>>): Address => {
  const source = referenced(memory, context, args["from"], `${name}.from`)
  const edges = edgeSet([source])
  return memory.append(encodeJson({ ...extra, from: index(edges, source) }), edges)
}

const sourceProjection = (argument: Block, name: string): Readonly<Record<string, Json>> => {
  const args = decodeJson(argument.data())
  if (!isJsonObject(args) || args["from"] !== 0) throw new Error(`${name} argument has an invalid edge index`)
  return Object.freeze({ ...args, from: oneEdge(argument, name).toString() })
}

const pathProjection = (argument: Block, name: string): Readonly<Record<string, Json>> => {
  const args = decodeArgument(argument, name)
  exactArguments(args, ["path"])
  pathArgument(args, name)
  return args
}

const editArguments = (value: Json | undefined): readonly Edit[] => {
  if (!Array.isArray(value) || value.length === 0) throw new Error("edit_file.edits must be a non-empty array")
  return Object.freeze(value.map((held, at): Edit => {
    if (!isJsonObject(held)) throw new Error(`edit_file edit ${at + 1} must be an object`)
    const unknown = Object.keys(held).find((key) => !["old", "new", "all", "expect", "after"].includes(key))
    if (unknown !== undefined) throw new Error(`edit_file edit ${at + 1} has unknown field ${unknown}`)
    const replacement = held["new"]
    if (typeof replacement !== "string") throw new Error(`edit_file edit ${at + 1}.new must be a string`)
    if (held["after"] !== undefined) {
      if (Object.keys(held).some((key) => !["new", "after"].includes(key))) throw new Error(`edit_file edit ${at + 1} insertion accepts only after and new`)
      if (!Number.isSafeInteger(held["after"]) || (held["after"] as number) < 0) throw new Error(`edit_file edit ${at + 1}.after must be a non-negative integer`)
      if (replacement === "") throw new Error(`edit_file edit ${at + 1}.new must not be empty for insertion`)
      return Object.freeze({ kind: "insert", after: held["after"] as number, replacement })
    }
    const old = held["old"]
    if (typeof old !== "string" || old === "") throw new Error(`edit_file edit ${at + 1}.old must be a non-empty string`)
    const all = held["all"] ?? false
    if (typeof all !== "boolean") throw new Error(`edit_file edit ${at + 1}.all must be boolean`)
    const expect = held["expect"]
    if (expect !== undefined && (!Number.isSafeInteger(expect) || (expect as number) <= 0)) throw new Error(`edit_file edit ${at + 1}.expect must be a positive integer`)
    return Object.freeze({ kind: "replace", old, replacement, all, ...(expect === undefined ? {} : { expect: expect as number }) })
  }))
}

const insertionOffset = (text: string, after: number): number => {
  if (after === 0) return 0
  let line = 0
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === "\n" && ++line === after) return at + 1
  }
  const lines = text === "" ? 0 : line + (text.endsWith("\n") ? 0 : 1)
  if (after === lines) return text.length
  throw new Error(`edit_file.after ${after} is past the last line ${lines}`)
}

const applyEdits = (text: string, edits: readonly Edit[]): string => {
  const changes: Change[] = []
  edits.forEach((edit, at) => {
    if (edit.kind === "insert") {
      const start = insertionOffset(text, edit.after)
      changes.push({ start, end: start, replacement: edit.replacement, edit: at })
      return
    }
    const sites: number[] = []
    for (let found = text.indexOf(edit.old); found >= 0; found = text.indexOf(edit.old, found + edit.old.length)) sites.push(found)
    if (sites.length === 0) throw new Error(`edit_file edit ${at + 1} found no match`)
    if (edit.expect !== undefined && sites.length !== edit.expect) throw new Error(`edit_file edit ${at + 1} expected ${edit.expect} matches, found ${sites.length}`)
    if (!edit.all && sites.length !== 1) throw new Error(`edit_file edit ${at + 1} requires one match, found ${sites.length}`)
    for (const start of edit.all ? sites : sites.slice(0, 1)) changes.push({ start, end: start + edit.old.length, replacement: edit.replacement, edit: at })
  })
  changes.sort((left, right) => left.start - right.start || left.end - right.end)
  for (let at = 1; at < changes.length; at += 1) {
    const prior = changes[at - 1] as Change
    const current = changes[at] as Change
    if (current.start < prior.end || (current.start === prior.start && current.end === current.start && prior.end === prior.start)) throw new Error(`edit_file edits ${prior.edit + 1} and ${current.edit + 1} overlap`)
  }
  let result = text
  for (const change of changes.reverse()) result = result.slice(0, change.start) + change.replacement + result.slice(change.end)
  return result
}

const fileTool = (definition: ToolDefinition, encode: Tool["encode"], project: Tool["project"], execute: Tool["execute"]): Tool => Object.freeze({ definition, encode, project, execute })

export class FileTools {
  readonly tools: readonly Tool[]
  readonly #files: Files
  readonly #limits: FileLimits

  constructor(files: Files, limits: FileLimits) {
    for (const [name, value] of Object.entries(limits)) if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} limit must be a positive integer`)
    this.#files = files
    this.#limits = Object.freeze({ ...limits })
    this.tools = Object.freeze([this.#readFile(), this.#writeFile(), this.#editFile(), this.#readDirectory(), this.#writeDirectory()])
  }

  #readFile(): Tool {
    const name = "read_file"
    const definition: ToolDefinition = {
      name,
      description: "Read one workspace file into immutable graph memory. The returned value is the exact file bytes and its Address.",
      parameters: { type: "object", required: ["path"], additionalProperties: false, properties: { path: { type: "string" } } },
    }
    return fileTool(definition,
      (memory, _context, args) => {
        exactArguments(args, ["path"])
        pathArgument(args, name)
        return memory.append(encodeJson(args), [])
      },
      (argument) => pathProjection(argument, name),
      async (memory, invocation) => {
        const args = argumentObject(memory, invocation.argument, name)
        exactArguments(args, ["path"])
        const path = pathArgument(args, name)
        const value = this.#files.read(path)
        if (value === undefined) throw new Error(`filesystem value does not stand: ${path}`)
        if (value.kind !== "file") throw new Error(`filesystem value is not a file: ${path}`)
        if (value.size > this.#limits.bytes) throw new Error(`${name} exceeds byte limit ${this.#limits.bytes}`)
        return memory.append(fileBytes(value), [])
      })
  }

  #writeFile(): Tool {
    const name = "write_file"
    const definition: ToolDefinition = {
      name,
      description: "Write exact bytes to one workspace file. Supply complete new UTF-8 text or the Address of a visible Block in from. The returned value is the written byte Block; replay writes the same value.",
      parameters: { type: "object", required: ["path"], additionalProperties: false, properties: { path: { type: "string" }, text: { type: "string" }, from: { type: "string" } } },
    }
    return fileTool(definition,
      (memory, context, args) => {
        exactArguments(args, ["path"], ["text", "from"])
        const path = pathArgument(args, name)
        if ((args["text"] === undefined) === (args["from"] === undefined)) throw new Error(`${name} requires exactly one of text and from`)
        let source: Address
        if (args["text"] !== undefined) {
          if (typeof args["text"] !== "string") throw new Error(`${name}.text must be a string`)
          source = memory.append(encoder.encode(args["text"]), [])
        } else {
          const referencedAddress = referenced(memory, context, args["from"], `${name}.from`)
          const referencedBlock = memory.get(referencedAddress)
          if (referencedBlock === undefined) throw new Error(`${name}.from does not stand: ${referencedAddress}`)
          source = memory.append(referencedBlock.data(), [])
        }
        const edges = edgeSet([source])
        return memory.append(encodeJson({ path, from: index(edges, source) }), edges)
      },
      (argument) => {
        const args = sourceProjection(argument, name)
        exactArguments(args, ["path", "from"])
        pathArgument(args, name)
        return args
      },
      async (memory, invocation) => {
        const argument = memory.get(invocation.argument)
        if (argument === undefined) throw new Error(`${name} argument does not stand`)
        const args = sourceProjection(argument, name)
        exactArguments(args, ["path", "from"])
        const path = pathArgument(args, name)
        const source = oneEdge(argument, name)
        const block = memory.get(source)
        if (block === undefined) throw new Error(`${name} source does not stand: ${source}`)
        if (block.data().length > this.#limits.bytes) throw new Error(`${name} exceeds byte limit ${this.#limits.bytes}`)
        this.#files.write(path, fileValue(block.data()))
        return source
      })
  }

  #editFile(): Tool {
    const name = "edit_file"
    const definition: ToolDefinition = {
      name,
      description: "Replace exact text or insert after a line in one UTF-8 workspace file. from is the visible Address returned by read_file and is the compare value: a different current value is refused, and a successful whole-file replacement is atomic. All edits are located in that immutable source before any replacement.",
      parameters: {
        type: "object",
        required: ["path", "from", "edits"],
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          from: { type: "string" },
          edits: { type: "array", minItems: 1, items: { type: "object", required: ["new"], additionalProperties: false, properties: { old: { type: "string" }, new: { type: "string" }, all: { type: "boolean" }, expect: { type: "integer", minimum: 1 }, after: { type: "integer", minimum: 0 } } } },
        },
      },
    }
    return fileTool(definition,
      (memory, context, args) => {
        exactArguments(args, ["path", "from", "edits"])
        const path = pathArgument(args, name)
        editArguments(args["edits"])
        return sourceArgument(memory, context, args, name, { path, edits: args["edits"] as Json })
      },
      (argument) => {
        const args = sourceProjection(argument, name)
        exactArguments(args, ["path", "from", "edits"])
        pathArgument(args, name)
        editArguments(args["edits"])
        return args
      },
      async (memory, invocation) => {
        const argument = memory.get(invocation.argument)
        if (argument === undefined) throw new Error(`${name} argument does not stand`)
        const args = sourceProjection(argument, name)
        exactArguments(args, ["path", "from", "edits"])
        const path = pathArgument(args, name)
        const expected = oneEdge(argument, name)
        const expectedBlock = memory.get(expected)
        if (expectedBlock === undefined) throw new Error(`${name} source does not stand: ${expected}`)
        let source: string
        try { source = decoder.decode(expectedBlock.data()) } catch { throw new Error(`${name} source is not UTF-8`) }
        const resultBytes = encoder.encode(applyEdits(source, editArguments(args["edits"])))
        if (resultBytes.length > this.#limits.bytes) throw new Error(`${name} result exceeds byte limit ${this.#limits.bytes}`)
        const result = memory.append(resultBytes, [])
        const current = this.#files.read(path)
        if (current === undefined) throw new Error(`filesystem value does not stand: ${path}`)
        if (current.kind !== "file") throw new Error(`filesystem value is not a file: ${path}`)
        if (current.size > this.#limits.bytes) throw new Error(`${name} exceeds byte limit ${this.#limits.bytes}`)
        const currentAddress = memory.append(fileBytes(current), [])
        if (currentAddress.equals(result)) return result
        if (!currentAddress.equals(expected)) throw new Error(`${name} refused because the file changed after read_file`)
        const resultBlock = memory.get(result)
        if (resultBlock === undefined) throw new Error(`${name} result does not stand`)
        this.#files.write(path, fileValue(resultBlock.data()))
        return result
      })
  }

  #readDirectory(): Tool {
    const name = "read_directory"
    const definition: ToolDefinition = {
      name,
      description: "Read one complete workspace directory into an immutable directory graph. Each directory Block contains canonical JSON entries [{name,kind,edge}], whose edge integers index that Block's canonical edge set. Use load on a visible child Address to descend.",
      parameters: { type: "object", required: ["path"], additionalProperties: false, properties: { path: { type: "string" } } },
    }
    return fileTool(definition,
      (memory, _context, args) => {
        exactArguments(args, ["path"])
        pathArgument(args, name)
        return memory.append(encodeJson(args), [])
      },
      (argument) => pathProjection(argument, name),
      async (memory, invocation) => {
        const args = argumentObject(memory, invocation.argument, name)
        exactArguments(args, ["path"])
        const path = pathArgument(args, name)
        const value = this.#files.read(path)
        if (value === undefined) throw new Error(`filesystem value does not stand: ${path}`)
        if (value.kind !== "directory") throw new Error(`filesystem value is not a directory: ${path}`)
        return manifest(value, memory, this.#limits)
      })
  }

  #writeDirectory(): Tool {
    const name = "write_directory"
    const definition: ToolDefinition = {
      name,
      description: "Write one visible immutable directory graph to an absent workspace path. Repeating the same write is idempotent; a different standing destination is refused.",
      parameters: { type: "object", required: ["path", "from"], additionalProperties: false, properties: { path: { type: "string" }, from: { type: "string" } } },
    }
    return fileTool(definition,
      (memory, context, args) => {
        exactArguments(args, ["path", "from"])
        return sourceArgument(memory, context, args, name, { path: pathArgument(args, name) })
      },
      (argument) => {
        const args = sourceProjection(argument, name)
        exactArguments(args, ["path", "from"])
        pathArgument(args, name)
        return args
      },
      async (memory, invocation) => {
        const argument = memory.get(invocation.argument)
        if (argument === undefined) throw new Error(`${name} argument does not stand`)
        const args = sourceProjection(argument, name)
        exactArguments(args, ["path", "from"])
        const path = pathArgument(args, name)
        const source = oneEdge(argument, name)
        const value = directoryEntries(memory, source, this.#limits)
        const standing = this.#files.read(path)
        if (standing !== undefined) {
          if (standing.kind !== "directory") throw new Error(`${name} destination is not a directory: ${path}`)
          if (manifest(standing, memory, this.#limits).equals(source)) return source
          throw new Error(`${name} destination already stands with different content: ${path}`)
        }
        this.#files.write(path, value)
        return source
      })
  }
}
