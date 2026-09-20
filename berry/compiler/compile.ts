import { continuationCalls } from "../processor/continuation.ts"
import { encodeUtf8 } from "../utils/utf8.ts"
import type { RelocatableBlock, RelocatableGraph } from "./link.ts"
import type { ToolDefinition } from "../model.ts"
import { toolDefinitionData, contextDefinitionData } from "../processor/context-descriptor.ts"
import { sourceFence, type SourceFence, type ContextDescriptorSource, type SourceSet } from "./source-format.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "../utils/json.ts"

const systemSymbol = (name: string): string => `${name}\u0000system`
const continuationSymbol = (name: string): string => `${name}\u0000on_stop`
/** The symbol of a world tool's definition Block: linked once, named by every descriptor that holds the tool. */
const toolSymbol = (name: string): string => `${name}\u0000tool`

/** A deferred reading names the whole descriptor, including its direct interface.
 * Compilation erases the source syntax; load never parses frontmatter. */
const REFERENCE = /\[\[\s*([^\[\]\r\n]+?)\s*\]\]/g

type BodyPart = Uint8Array | Readonly<{ symbol: string; value: "reference" }>

/** The transclusion: a line that is exactly `{{name}}` is another definition's body written here, whole. A teaching
 * whose trigger stands whenever this frame stands (an attached computer, a wall clock) is the frame's own words
 * from birth, not a load the model must think of; `[[name]]` stays for teachings only the model can see the need
 * of. Fenced code is left as written; an inclusion may include, never itself or an ancestor. */
const INCLUSION = /^\{\{\s*([^{}\r\n]+?)\s*\}\}$/

/** A path selects a container, optionally #name within it. A bare name selects a local definition first,
 * otherwise the library's unique definition of that name. Ambiguity never depends on file traversal order. */
export const sourceEntry = (source: SourceSet, spelling: string, from?: ContextDescriptorSource): readonly [string, ContextDescriptorSource] | undefined => {
  let found: [string, ContextDescriptorSource][]
  if (!spelling.includes("/") && !spelling.includes("#") && !spelling.endsWith(".md")) {
    found = [...source].filter(([, value]) => value.name === spelling)
    const local = from?.sourcePath === undefined ? [] : found.filter(([, value]) => value.sourcePath === from.sourcePath)
    if (local.length > 0) found = local
  } else {
    if (from !== undefined && from.sourcePath === undefined) throw new Error(`${from.name}: ${spelling} needs a source container path; graph sources use definition names`)
    const [path, name, extra] = spelling.split("#")
    if (extra !== undefined || name === "") throw new Error(`${spelling}: a source selector is path#name`)
    if (path!.startsWith("/")) throw new Error(`${spelling}: must be a relative source path`)
    const segments = from?.sourcePath?.split("/").slice(0, -1) ?? []
    for (const segment of path!.split("/")) {
      if (segment === "" || segment === ".") continue
      if (segment === "..") {
        if (segments.pop() === undefined) throw new Error(`${spelling}: escapes the source root`)
      } else segments.push(segment)
    }
    const joined = segments.join("/")
    const file = path === "" ? from?.sourcePath : joined.endsWith(".md") ? joined : `${joined}.md`
    found = [...source].filter(([, value]) => value.sourcePath !== undefined && value.sourcePath === file && (name === undefined || value.name === name))
  }
  if (found.length > 1) throw new Error(`${spelling}: names multiple definitions; use a relative path with #name to select one`)
  return found[0]
}

const resolve = (descriptor: ContextDescriptorSource, source: SourceSet, spelling: string, form: string): readonly [string, ContextDescriptorSource] => {
  const found = sourceEntry(source, spelling, descriptor)
  if (found !== undefined) return found
  throw new Error(`${descriptor.name}: ${form} names no definition`)
}

const expanded = (symbol: string, descriptor: ContextDescriptorSource, source: SourceSet, stack: readonly string[] = []): Readonly<{ body: string; inclusions: readonly string[] }> => {
  const inclusions: string[] = []
  let fence: SourceFence | undefined
  const lines = descriptor.body.split("\n").map((line) => {
    const before = fence
    fence = sourceFence(line, fence)
    const name = before === undefined && fence === undefined ? INCLUSION.exec(line)?.[1] : undefined
    if (name === undefined) return before !== undefined || fence !== undefined ? line : line.replace(REFERENCE, (_, spelling: string) => {
      const referred = resolve(descriptor, source, spelling, `[[${spelling}]]`)
      if (referred[0] === symbol) throw new Error(`${descriptor.name}: a definition cannot reference itself`)
      return `[[${referred[0]}]]`
    })
    const included = resolve(descriptor, source, name, `{{${name}}}`)
    if (included[0] === symbol || stack.includes(included[0])) throw new Error(`${descriptor.name}: {{${name}}} includes itself`)
    const inner = expanded(included[0], included[1], source, [...stack, symbol])
    for (const held of [included[0], ...inner.inclusions]) if (!inclusions.includes(held)) inclusions.push(held)
    return inner.body
  })
  return Object.freeze({ body: lines.join("\n"), inclusions: Object.freeze(inclusions) })
}

const bodyParts = (symbol: string, descriptor: ContextDescriptorSource, source: SourceSet): Readonly<{ parts: readonly BodyPart[]; references: readonly string[]; inclusions: readonly string[] }> => {
  const parts: BodyPart[] = []
  const references: string[] = []
  const { body, inclusions } = expanded(symbol, descriptor, source)
  let text = ""
  let fence: SourceFence | undefined
  const flush = (): void => { if (text !== "") { parts.push(encodeUtf8(text)); text = "" } }
  for (const [index, line] of body.split("\n").entries()) {
    const separator = index === 0 ? "" : "\n"
    const before = fence
    fence = sourceFence(line, fence)
    if (before !== undefined || fence !== undefined) {
      text += separator + line
      continue
    }
    text += separator
    let at = 0
    for (const match of line.matchAll(REFERENCE)) {
      const name = match[1] as string
      const referred = source.get(name)
      if (referred === undefined) throw new Error(`${descriptor.name}: [[${name}]] names no definition`)
      if (name === symbol) throw new Error(`${descriptor.name}: a definition cannot reference itself`)
      text += `${line.slice(at, match.index)}${referred.name} — ${referred.description.replace(/\s+/g, " ")} (load: `
      flush()
      parts.push(Object.freeze({ symbol: name, value: "reference" as const }))
      text += ")"
      if (!references.includes(name)) references.push(name)
      at = (match.index as number) + match[0].length
    }
    text += line.slice(at)
  }
  flush()
  return Object.freeze({ parts: Object.freeze(parts), references: Object.freeze(references), inclusions })
}

/** The tool list is the surface: every name in a descriptor's tools is an edge, to a definition of this source (a
 * routine) or to the definition Block of a world tool the composition offers; the edge is the grant. */
const jsonParts = (value: Json, references: ReadonlyMap<string, string>, path: string[] = []): RelocatableBlock["data"] => {
  const symbol = references.get(path.join("\u0000"))
  if (symbol !== undefined) return [encodeUtf8('"'), { symbol, value: "reference" }, encodeUtf8('"')]
  if (Array.isArray(value)) return [encodeUtf8("["), ...value.flatMap((item, index) => [...(index === 0 ? [] : [encodeUtf8(",")]), ...jsonParts(item, references, [...path, String(index)])]), encodeUtf8("]")]
  if (isJsonObject(value)) return [encodeUtf8("{"), ...Object.keys(value).sort().flatMap((key, index) => [...(index === 0 ? [] : [encodeUtf8(",")]), encodeJson(key), encodeUtf8(":"), ...jsonParts(value[key]!, references, [...path, key])]), encodeUtf8("}")]
  return [encodeJson(value)]
}

const target = (symbol: string, descriptor: ContextDescriptorSource, tools: readonly string[]): RelocatableBlock => {
  const system = systemSymbol(symbol)
  const continuation = descriptor.on_stop === undefined ? undefined : continuationSymbol(symbol)
  const data = contextDefinitionData(descriptor, continuation)
  return Object.freeze({
    data: Object.freeze([{ symbol: system, value: "index" as const }, ...(continuation === undefined ? [data] : jsonParts(decodeJson(data), new Map([["on_stop", continuation]])))]),
    edges: Object.freeze([system, ...tools, ...(continuation === undefined ? [] : [continuation])]),
  })
}

const reachable = (source: SourceSet, root: string): ReadonlyMap<string, ReturnType<typeof bodyParts>> => {
  const found = new Map<string, ReturnType<typeof bodyParts>>()
  const visit = (name: string): void => {
    if (found.has(name)) return
    const descriptor = source.get(name)
    if (descriptor === undefined) throw new Error(`source dependency is unresolved: ${name}`)
    const body = bodyParts(name, descriptor, source)
    found.set(name, body)
    for (const tool of descriptor.tools) {
      const entry = sourceEntry(source, tool, descriptor)
      if (entry !== undefined) visit(entry[0])
    }
    for (const node of continuationCalls(descriptor.on_stop)) {
      const entry = sourceEntry(source, node.call, descriptor)
      if (entry !== undefined) visit(entry[0])
    }
    for (const reference of body.references) visit(reference)
    for (const included of body.inclusions) visit(included)
  }
  visit(root)
  return found
}

/** A source library may contain several entrypoints. Select one closed definition graph
 * using the same dependency law as compilation, without filesystem conventions. */
export const selectSource = (source: SourceSet, root: string): SourceSet => {
  const entry = sourceEntry(source, root)
  if (entry === undefined) throw new Error(`source root is missing: ${root}`)
  const selected = reachable(source, entry[0])
  return new Map([...source].filter(([name]) => selected.has(name)))
}

/** Erase one closed set of source definitions into a relocatable graph. `offered` holds the world's tools the composition
 * offers, by name; a descriptor naming a tool that is neither a definition of this source nor offered is refused
 * here, at birth, never silently unoffered. */
export const compileSource = (source: SourceSet, root: string, offered: ReadonlyMap<string, ToolDefinition> = new Map()): RelocatableGraph => {
  const entry = sourceEntry(source, root)
  if (entry === undefined) throw new Error(`source root is missing: ${root}`)
  const held = new Set<string>()
  const interfaces = new Map<string, readonly string[]>()
  const continuations = new Map<string, RelocatableBlock>()
  for (const [symbol, descriptor] of source) {
    const names = new Set<string>()
    interfaces.set(symbol, descriptor.tools.map(spelling => {
      const resolved = sourceEntry(source, spelling, descriptor)
      const definition = resolved?.[1] ?? offered.get(spelling)
      if (definition === undefined) throw new Error(`${descriptor.name}: tools names ${spelling}, which is neither a definition of this source nor a tool the composition offers (${[...offered.keys()].sort().join(", ") || "none"})`)
      if (names.has(definition.name)) throw new Error(`${descriptor.name}: direct tools contain duplicate callable name ${definition.name}; expose one per interface`)
      names.add(definition.name)
      if (resolved !== undefined) return resolved[0]
      held.add(spelling)
      return toolSymbol(spelling)
    }))
    if (descriptor.on_stop !== undefined) {
      const references = new Map<string, string>()
      for (const node of continuationCalls(descriptor.on_stop)) {
        const resolved = sourceEntry(source, node.call, descriptor)
        if (resolved === undefined && !offered.has(node.call)) throw new Error(`${descriptor.name}: continuation call names no callable: ${node.call}`)
        if (resolved === undefined) held.add(node.call)
        references.set(node.path.join("\u0000"), resolved?.[0] ?? toolSymbol(node.call))
      }
      continuations.set(symbol, { data: jsonParts(descriptor.on_stop as unknown as Json, references), edges: [...new Set(references.values())] })
    }
  }
  const live = reachable(source, entry[0])
  if (live.size !== source.size) {
    const dead = [...source.keys()].filter((name) => !live.has(name)).sort()
    throw new Error(`source contains unreachable context descriptors: ${dead.join(", ")}`)
  }
  const blocks = new Map<string, RelocatableBlock>()
  for (const name of held) blocks.set(toolSymbol(name), Object.freeze({ data: Object.freeze([toolDefinitionData(offered.get(name)!)]), edges: Object.freeze([]) }))
  for (const [symbol, descriptor] of source) {
    const body = live.get(symbol)!
    const continuation = continuations.get(symbol)
    if (continuation !== undefined) blocks.set(continuationSymbol(symbol), continuation)
    blocks.set(systemSymbol(symbol), Object.freeze({ data: body.parts, edges: Object.freeze(body.references) }))
    blocks.set(symbol, target(symbol, descriptor, interfaces.get(symbol)!))
  }
  return Object.freeze({ root: entry[0], blocks })
}
