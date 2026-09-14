import { encodeUtf8 } from "../utils/utf8.ts"
import type { RelocatableBlock, RelocatableGraph } from "./link.ts"
import type { ToolDefinition } from "../model.ts"
import { toolDefinitionData } from "../processor/context-descriptor.ts"
import type { ContextDescriptorSource, SourceSet } from "./source-format.ts"

const systemSymbol = (name: string): string => `${name}\u0000system`
/** The symbol of a world tool's definition Block: linked once, named by every descriptor that holds the tool. */
const toolSymbol = (name: string): string => `${name}\u0000tool`

/** A deferred reading names the whole descriptor, including its direct interface.
 * Compilation erases the source syntax; load never parses frontmatter. */
const NAME = "[a-zA-Z0-9_./-]+"
const REFERENCE = new RegExp(`\\[\\[\\s*(${NAME})\\s*\\]\\]`, "g")

type BodyPart = Uint8Array | Readonly<{ symbol: string; value: "reference" }>

/** The transclusion: a line that is exactly `{{name}}` is another definition's body written here, whole. A teaching
 * whose trigger stands whenever this frame stands (an attached computer, a wall clock) is the frame's own words
 * from birth, not a load the model must think of; `[[name]]` stays for teachings only the model can see the need
 * of. Fenced code is left as written; an inclusion may include, never itself or an ancestor. */
const INCLUSION = new RegExp(`^\\{\\{\\s*(${NAME})\\s*\\}\\}$`)

const resolve = (descriptor: ContextDescriptorSource, source: SourceSet, spelling: string, form: string): ContextDescriptorSource => {
  if (!spelling.includes("/") && !spelling.endsWith(".md")) {
    const named = source.get(spelling)
    if (named !== undefined) return named
  } else if (descriptor.sourcePath !== undefined) {
    const segments = descriptor.sourcePath.split("/").slice(0, -1)
    if (spelling.startsWith("/")) throw new Error(`${descriptor.name}: ${form} must be a relative source path`)
    for (const segment of spelling.split("/")) {
      if (segment === "" || segment === ".") continue
      if (segment === "..") {
        if (segments.pop() === undefined) throw new Error(`${descriptor.name}: ${form} escapes the source root`)
      } else segments.push(segment)
    }
    const path = segments.join("/")
    const file = path.endsWith(".md") ? path : `${path}.md`
    const found = [...source.values()].filter(value => value.sourcePath === file)
    if (found.length > 1) throw new Error(`${descriptor.name}: ${form} names multiple definitions; use a definition name`)
    if (found[0] !== undefined) return found[0]
  }
  throw new Error(`${descriptor.name}: ${form} names no definition`)
}

const fenced = (line: string, fence: Readonly<{ marker: string; length: number }> | undefined): Readonly<{ marker: string; length: number }> | undefined => {
  if (fence !== undefined) {
    const closing = line.trim()
    return closing.length >= fence.length && [...closing].every((character) => character === fence.marker) ? undefined : fence
  }
  const opening = /^(`{3,}|~{3,})/.exec(line)?.[1]
  return opening === undefined ? undefined : { marker: opening[0] as string, length: opening.length }
}

const expanded = (descriptor: ContextDescriptorSource, source: SourceSet, stack: readonly string[] = []): Readonly<{ body: string; inclusions: readonly string[] }> => {
  const inclusions: string[] = []
  let fence: Readonly<{ marker: string; length: number }> | undefined
  const lines = descriptor.body.split("\n").map((line) => {
    const before = fence
    fence = fenced(line, fence)
    const name = before === undefined && fence === undefined ? INCLUSION.exec(line)?.[1] : undefined
    if (name === undefined) return before !== undefined || fence !== undefined ? line : line.replace(REFERENCE, (_, spelling: string) => {
      const referred = resolve(descriptor, source, spelling, `[[${spelling}]]`)
      if (referred.name === descriptor.name) throw new Error(`${descriptor.name}: a definition cannot reference itself`)
      return `[[${referred.name}]]`
    })
    const included = resolve(descriptor, source, name, `{{${name}}}`)
    if (included.name === descriptor.name || stack.includes(included.name)) throw new Error(`${descriptor.name}: {{${name}}} includes itself`)
    const inner = expanded(included, source, [...stack, descriptor.name])
    for (const held of [included.name, ...inner.inclusions]) if (!inclusions.includes(held)) inclusions.push(held)
    return inner.body
  })
  return Object.freeze({ body: lines.join("\n"), inclusions: Object.freeze(inclusions) })
}

const bodyParts = (descriptor: ContextDescriptorSource, source: SourceSet): Readonly<{ parts: readonly BodyPart[]; references: readonly string[]; inclusions: readonly string[] }> => {
  const parts: BodyPart[] = []
  const references: string[] = []
  const { body, inclusions } = expanded(descriptor, source)
  let text = ""
  let fence: Readonly<{ marker: string; length: number }> | undefined
  const flush = (): void => { if (text !== "") { parts.push(encodeUtf8(text)); text = "" } }
  for (const [index, line] of body.split("\n").entries()) {
    const separator = index === 0 ? "" : "\n"
    const before = fence
    fence = fenced(line, fence)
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
      if (name === descriptor.name) throw new Error(`${descriptor.name}: a definition cannot reference itself`)
      text += `${line.slice(at, match.index)}${name} — ${referred.description.replace(/\s+/g, " ")} (load: `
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
const target = (descriptor: ContextDescriptorSource, source: SourceSet): RelocatableBlock => {
  const system = systemSymbol(descriptor.name)
  return Object.freeze({
    data: Object.freeze([{ symbol: system, value: "index" as const }, toolDefinitionData(descriptor)]),
    edges: Object.freeze([system, ...descriptor.tools.map((name) => source.has(name) ? name : toolSymbol(name))]),
  })
}

const reachable = (source: SourceSet, root: string): ReadonlySet<string> => {
  const found = new Set<string>()
  const visit = (name: string): void => {
    if (found.has(name)) return
    const descriptor = source.get(name)
    if (descriptor === undefined) throw new Error(`source dependency is unresolved: ${name}`)
    found.add(name)
    for (const tool of descriptor.tools) if (source.has(tool)) visit(tool)
    const body = bodyParts(descriptor, source)
    for (const reference of body.references) visit(reference)
    for (const included of body.inclusions) visit(included)
  }
  visit(root)
  return found
}

/** A source library may contain several entrypoints. Select one closed program
 * using the same dependency law as compilation, without filesystem conventions. */
export const selectSource = (source: SourceSet, root: string): SourceSet => {
  const selected = reachable(source, root)
  return new Map([...source].filter(([name]) => selected.has(name)))
}

/** Erase one closed source program into a relocatable graph. `offered` holds the world's tools the composition
 * offers, by name; a descriptor naming a tool that is neither a definition of this source nor offered is refused
 * here, at birth, never silently unoffered. */
export const compileSource = (source: SourceSet, root: string, offered: ReadonlyMap<string, ToolDefinition> = new Map()): RelocatableGraph => {
  for (const [symbol, descriptor] of source) if (symbol !== descriptor.name) throw new Error(`${symbol}: source key differs from context descriptor name ${descriptor.name}`)
  if (!source.has(root)) throw new Error(`source root is missing: ${root}`)
  const held = new Set<string>()
  for (const descriptor of source.values()) for (const name of descriptor.tools) {
    if (source.has(name)) continue
    if (!offered.has(name)) throw new Error(`${descriptor.name}: tools names ${name}, which is neither a definition of this source nor a tool the composition offers (${[...offered.keys()].sort().join(", ") || "none"})`)
    held.add(name)
  }
  const live = reachable(source, root)
  if (live.size !== source.size) {
    const dead = [...source.keys()].filter((name) => !live.has(name)).sort()
    throw new Error(`source contains unreachable context descriptors: ${dead.join(", ")}`)
  }
  const blocks = new Map<string, RelocatableBlock>()
  for (const name of held) blocks.set(toolSymbol(name), Object.freeze({ data: Object.freeze([toolDefinitionData(offered.get(name)!)]), edges: Object.freeze([]) }))
  for (const descriptor of source.values()) {
    const body = bodyParts(descriptor, source)
    blocks.set(systemSymbol(descriptor.name), Object.freeze({ data: body.parts, edges: Object.freeze(body.references) }))
    blocks.set(descriptor.name, target(descriptor, source))
  }
  return Object.freeze({ root, blocks })
}
