import type { WireContent, WireJson } from "../../../server/wire.ts"

/** Resolver exposes both a label and its relative spelling so Markdown and
 * tool operands accept either. A presentation names the capability once; a
 * relative-only label remains because it has no canonical twin. */
export const presentedBindings = (bindings: Readonly<Record<string, string>>): readonly (readonly [string, string])[] =>
  Object.entries(bindings).filter(([name, address]) => !name.startsWith("./") || bindings[name.slice(2)] !== address)

/** The wire-side projection of Resolver.bindings (§7): the declaration and
 * its trailing typed edges are one finite relation. Glass interprets the
 * accepted record; malformed suffixes remain ordinary result data and never
 * become attachments. */
export const resultBindings = (content: WireContent): readonly Readonly<{ name: string; block: string }>[] => {
  for (const [at, part] of content.entries()) {
    if (part.kind !== "json" || typeof part.value !== "object" || part.value === null || Array.isArray(part.value)) continue
    const declared = (part.value as Readonly<Record<string, WireJson>>)["bindings"]
    if (!Array.isArray(declared) || declared.some((name) => typeof name !== "string" || name === "")) continue
    const names = declared as readonly string[]
    if (new Set(names).size !== names.length) continue
    const values = content.slice(at + 1)
    if (values.length !== names.length || values.some((value) => value.kind !== "block")) continue
    return names.map((name, index) => ({ name, block: (values[index] as Extract<WireContent[number], { kind: "block" }>).block }))
  }
  return []
}
