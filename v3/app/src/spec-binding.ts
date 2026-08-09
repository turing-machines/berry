/**
 * THE BINDING LANGUAGE of a spec card: how a written property reaches the
 * data model, and nothing else. One decision — the grammar of a path and of
 * an interpolation — kept apart from what a spec IS (spec.ts) and from how
 * a message reads (message-view.ts), because the three change on different
 * tapes: this one grows a spelling every time a model reaches for a form
 * the reader does not know yet.
 *
 * Nothing here is ever evaluated. A binding names a PATH; an expression
 * renders as nothing, never as its own source text.
 */
import { type JsonValue, isObject } from "./json.ts"

/**
 * A path into the data, read through every spelling in use: RFC 6901
 * (`/a/b`), the bare key a control writes at, and the dotted `data.a.b`
 * form models reach for inside interpolations.
 */
export const segmentsOf = (path: string): readonly string[] | undefined => {
  let rest = path.trim()
  // The whole state has exactly TWO spellings. An expression that names
  // NOTHING is not one of them: a live card printed its entire data model
  // into the middle of a sentence because the model wrote "${...}" while
  // explaining the syntax, and dots-only reduced to the same empty path
  // as "${data}".
  if (rest === "data" || rest === "$") return []
  if (rest.startsWith("data.") || rest.startsWith("data/")) rest = rest.slice(5)
  const segments = rest.split(/[./]/).filter((segment) => segment !== "")
  return segments.length === 0 ? undefined : segments
}

const lookup = (data: Readonly<{ [key: string]: JsonValue }>, path: string): JsonValue | undefined => {
  const segments = segmentsOf(path)
  if (segments === undefined) return undefined
  let cursor: JsonValue | undefined = data as JsonValue
  for (const segment of segments) {
    if (!isObject(cursor)) return undefined
    cursor = cursor[segment]
  }
  return cursor
}

/**
 * Where the `${…}` opened at `start` closes. Braces NEST and quotes hold
 * their own: a reader that stopped at the first `}` cut the model's own
 * text in half and printed the rest of its source into the card — the live
 * tape's greeting line ended as `friend!' : data.lang === 'fr' ? …`. The
 * scan reads structure only; nothing here is ever evaluated.
 */
const closingBrace = (text: string, start: number): number => {
  let depth = 0
  let quote: string | undefined
  for (let at = start; at < text.length; at += 1) {
    const character = text[at]!
    if (quote !== undefined) {
      if (character === "\\") at += 1
      else if (character === quote) quote = undefined
      continue
    }
    if (character === "'" || character === '"' || character === "`") quote = character
    else if (character === "{") depth += 1
    else if (character === "}") {
      depth -= 1
      if (depth === 0) return at
    }
  }
  return -1
}

/** The one wrapper models write around a binding. Enumerated, never
 * evaluated: a spec is data, and no expression ever runs here. */
const WRAPPED = /^\s*(JSON\.stringify|json|String|string)\s*\(([^)]*)\)\s*$/
/** A binding with its own fallback — `${data.name ?? 'friend'}`, the
 * spelling every model writes for "or this if absent". The right side is a
 * LITERAL, never another expression: still nothing is evaluated. */
const DEFAULTED = /^\s*(.+?)\s*(?:\?\?|\|\|)\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`|([\d.]+)|(true|false|null))\s*$/

const shown = (value: JsonValue | undefined): string =>
  value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value)

/**
 * `${…}` inside a string is a binding into the data. Every model reaches
 * for it — it is the template literal it writes code with, and the
 * interpolation the published shape uses in its format strings — so a
 * reader that only knew `{ path }` printed `${data.name}` on screen while
 * telling the user it substitutes. What stands inside is a PATH, never
 * code; an unresolvable expression renders as nothing, never as its own
 * source text.
 */
export const interpolate = (text: string, data: Readonly<{ [key: string]: JsonValue }>): string => {
  let out = ""
  let at = 0
  for (;;) {
    const start = text.indexOf("${", at)
    if (start === -1) return out + text.slice(at)
    const close = closingBrace(text, start + 1)
    // An opening that never closes is not a binding: the words stand as
    // the model wrote them.
    if (close === -1) return out + text.slice(at)
    out += text.slice(at, start) + valueOf(text.slice(start + 2, close), data)
    at = close + 1
  }
}

/** What ONE binding renders as. A path, a path with its literal fallback,
 * or the one wrapper models write around a path — anything else is an
 * expression, and an expression renders as NOTHING, never as its own
 * source text. */
const valueOf = (expression: string, data: Readonly<{ [key: string]: JsonValue }>): string => {
  const defaulted = DEFAULTED.exec(expression)
  if (defaulted !== null) {
    const value = lookup(data, defaulted[1]!)
    if (value !== undefined && value !== null && value !== "") return shown(value)
    const literal = defaulted[2] ?? defaulted[3] ?? defaulted[4] ?? defaulted[5] ?? defaulted[6] ?? ""
    return literal === "null" ? "" : literal
  }
  const wrapped = WRAPPED.exec(expression)
  if (wrapped !== null) {
    const value = lookup(data, wrapped[2]!)
    if (wrapped[1] === "JSON.stringify" || wrapped[1] === "json") {
      return value === undefined ? "" : JSON.stringify(value)
    }
    return shown(value)
  }
  return shown(lookup(data, expression))
}

/**
 * The bindings in this text that rendered NOTHING. The same scan the
 * substitution makes — one law, so what the surface reports is exactly
 * what it drew. A binding that renders empty is a hole in a sentence its
 * author cannot see: `${data.total}` where the data has no total, or an
 * expression this lane never evaluates.
 */
export type EmptyBinding = Readonly<{ binding: string; reason: string }>

/** WHERE the path stopped, in the words of what was standing there. A
 * fact that names only the symptom invites a wrong diagnosis: a live tape
 * reported `${JSON.stringify(data.entries.length)} rendered nothing` and
 * its author concluded the surface cannot expand JSON.stringify — when
 * the truth was that `length` is not a key in a list. */
const whyEmpty = (expression: string, data: Readonly<{ [key: string]: JsonValue }>): string => {
  const wrapped = WRAPPED.exec(expression)
  const path = wrapped !== null ? wrapped[2]! : (DEFAULTED.exec(expression)?.[1] ?? expression)
  const segments = segmentsOf(path)
  if (segments === undefined) return "it names no path at all"
  let cursor: JsonValue | undefined = data as JsonValue
  const walked: string[] = []
  for (const segment of segments) {
    if (!isObject(cursor)) {
      const stood = Array.isArray(cursor) ? "a list" : cursor === undefined ? "nothing" : `a ${typeof cursor}`
      return `"${walked.join(".")}" is ${stood}, and "${segment}" is not a key in it`
    }
    if (!(segment in cursor)) {
      const near = Object.keys(cursor)
      const held = near.length === 0 ? "nothing" : near.map((key) => `"${key}"`).join(", ")
      return `"${walked.concat(segment).join(".")}" is not there; ${walked.length === 0 ? "the data holds" : `"${walked.join(".")}" holds`} ${held}`
    }
    cursor = cursor[segment]
    walked.push(segment)
  }
  return cursor === undefined || cursor === null || cursor === "" ? "it is empty" : "it reads as nothing here"
}

export const unresolved = (text: string, data: Readonly<{ [key: string]: JsonValue }>): readonly EmptyBinding[] => {
  const empty: EmptyBinding[] = []
  let at = 0
  for (;;) {
    const start = text.indexOf("${", at)
    if (start === -1) return empty
    const close = closingBrace(text, start + 1)
    if (close === -1) return empty
    const expression = text.slice(start + 2, close)
    if (valueOf(expression, data) === "") {
      empty.push({ binding: `\${${expression}}`, reason: whyEmpty(expression, data) })
    }
    at = close + 1
  }
}

/** A measurement, read through the spellings models write: a number, or a
 * string carrying its unit ("12px"). Absence stays absence. */
export const measure = (value: JsonValue | undefined): number | undefined => {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value !== "string") return undefined
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** A property may be a literal, a `{ path }` binding, or a string carrying
 * `${…}` bindings inside it. */
export const resolve = (
  value: JsonValue | undefined,
  data: Readonly<{ [key: string]: JsonValue }>,
): JsonValue | undefined => {
  if (isObject(value) && typeof value["path"] === "string" && Object.keys(value).length === 1) {
    return lookup(data, value["path"])
  }
  if (typeof value === "string" && value.includes("${")) return interpolate(value, data)
  return value
}
