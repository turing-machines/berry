import { encodeUtf8 } from "../utils/utf8.ts"
import type { RelocatableBlock, RelocatableGraph } from "./link.ts"
import { TOOL_NAME_PATTERN, toolDefinitionData } from "../processor/context-descriptor.ts"
import type { ContextDescriptorSource, SourceSet } from "./source-format.ts"

const systemSymbol = (name: string): string => `${name}\u0000system`

/** THE SKILL REFERENCE: `[[name]]` in a definition body names another definition's system Block. It is rendered as
 * the name followed by the spelled reference (`name sha256:…`): the name is the handle the Model recalls, the
 * reference is its authority. The system Block carries the edge, so the skill is visible and `load` brings it into
 * the frame. Fenced code is left as written. */
const NAME = TOOL_NAME_PATTERN.replace(/^\^|\$$/g, "")
const REFERENCE = new RegExp(`\\[\\[(${NAME})\\]\\]`, "g")

/** THE INCLUSION: `{{name}}` in a definition body is that definition's body, expanded at compile time, so a
 * discipline authored once stands in every frame that includes it as constant system text. Nested inclusions
 * expand; an unknown name, a self inclusion or a cycle is refused; fenced code is left as written. */
const INCLUSION = new RegExp(`\\{\\{(${NAME})\\}\\}`, "g")

const included = (descriptor: ContextDescriptorSource, source: SourceSet, active: readonly string[] = []): string => {
  const chain = [...active, descriptor.name]
  let out = ""
  let fence: Readonly<{ marker: string; length: number }> | undefined
  for (const [index, line] of descriptor.body.split("\n").entries()) {
    if (index > 0) out += "\n"
    if (fence !== undefined) {
      const closing = line.trim()
      if (closing.length >= fence.length && [...closing].every((character) => character === fence!.marker)) fence = undefined
      out += line
      continue
    }
    const opening = /^(`{3,}|~{3,})/.exec(line)?.[1]
    if (opening !== undefined) {
      fence = { marker: opening[0] as string, length: opening.length }
      out += line
      continue
    }
    out += line.replace(INCLUSION, (_match, name: string) => {
      const inner = source.get(name)
      if (inner === undefined) throw new Error(`${descriptor.name}: {{${name}}} names no definition`)
      if (chain.includes(name)) throw new Error(`${descriptor.name}: {{${name}}} would include itself through ${chain.join(" -> ")}`)
      return included(inner, source, chain)
    })
  }
  return out
}

const inclusions = (body: string): readonly string[] => [...body.matchAll(INCLUSION)].map((match) => match[1] as string)

type BodyPart = Uint8Array | Readonly<{ symbol: string; value: "reference" }>

const bodyParts = (descriptor: ContextDescriptorSource, source: SourceSet): Readonly<{ parts: readonly BodyPart[]; references: readonly string[] }> => {
  const parts: BodyPart[] = []
  const references: string[] = []
  let text = ""
  let fence: Readonly<{ marker: string; length: number }> | undefined
  const flush = (): void => { if (text !== "") { parts.push(encodeUtf8(text)); text = "" } }
  for (const [index, line] of included(descriptor, source).split("\n").entries()) {
    const separator = index === 0 ? "" : "\n"
    if (fence !== undefined) {
      const closing = line.trim()
      if (closing.length >= fence.length && [...closing].every((character) => character === fence!.marker)) fence = undefined
      text += separator + line
      continue
    }
    const opening = /^(`{3,}|~{3,})/.exec(line)?.[1]
    if (opening !== undefined) {
      fence = { marker: opening[0] as string, length: opening.length }
      text += separator + line
      continue
    }
    text += separator
    let at = 0
    for (const match of line.matchAll(REFERENCE)) {
      const name = match[1] as string
      if (!source.has(name)) throw new Error(`${descriptor.name}: [[${name}]] names no definition`)
      if (name === descriptor.name) throw new Error(`${descriptor.name}: a definition cannot reference its own system`)
      text += `${line.slice(at, match.index)}${name} `
      flush()
      parts.push(Object.freeze({ symbol: systemSymbol(name), value: "reference" as const }))
      if (!references.includes(name)) references.push(name)
      at = (match.index as number) + match[0].length
    }
    text += line.slice(at)
  }
  flush()
  return Object.freeze({ parts: Object.freeze(parts), references: Object.freeze(references) })
}

const target = (descriptor: ContextDescriptorSource): RelocatableBlock => {
  const system = systemSymbol(descriptor.name)
  return Object.freeze({
    data: Object.freeze([{ symbol: system, value: "index" as const }, toolDefinitionData(descriptor)]),
    edges: Object.freeze([system, ...descriptor.tools]),
  })
}

const reachable = (source: SourceSet, root: string): ReadonlySet<string> => {
  const found = new Set<string>()
  const visit = (name: string): void => {
    if (found.has(name)) return
    const descriptor = source.get(name)
    if (descriptor === undefined) throw new Error(`source dependency is unresolved: ${name}`)
    found.add(name)
    for (const tool of descriptor.tools) visit(tool)
    for (const skill of bodyParts(descriptor, source).references) visit(skill)
    for (const part of inclusions(descriptor.body)) visit(part)
  }
  visit(root)
  return found
}

/** Erase one closed source program into a relocatable graph. */
export const compileSource = (source: SourceSet, root: string): RelocatableGraph => {
  for (const [symbol, descriptor] of source) if (symbol !== descriptor.name) throw new Error(`${symbol}: source key differs from context descriptor name ${descriptor.name}`)
  if (!source.has(root)) throw new Error(`source root is missing: ${root}`)
  const live = reachable(source, root)
  if (live.size !== source.size) {
    const dead = [...source.keys()].filter((name) => !live.has(name)).sort()
    throw new Error(`source contains unreachable context descriptors: ${dead.join(", ")}`)
  }
  const blocks = new Map<string, RelocatableBlock>()
  for (const descriptor of source.values()) {
    const body = bodyParts(descriptor, source)
    blocks.set(systemSymbol(descriptor.name), Object.freeze({ data: body.parts, edges: Object.freeze(body.references.map(systemSymbol)) }))
    blocks.set(descriptor.name, target(descriptor))
  }
  return Object.freeze({ root, blocks })
}
