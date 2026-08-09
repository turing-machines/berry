/**
 * The spec lane: an interface the model composes over the display's
 * catalog, rendered as a card at its block's place in the chat. Pure data
 * in, pure data out — no React, no network, no app imports — so every law
 * below is testable from the root suite.
 *
 * The shape follows the agent-composed-UI consensus (A2UI): a FLAT
 * component list with id references beside a separate data model, values
 * bound by JSON Pointer. What that consensus calls a surfaceId we already
 * have: the block the spec stands on. Identity is the record's, never a
 * session's.
 *
 * This module is the single source for reading what a model wrote. Both
 * projections — the message settling on the record and the pass streaming
 * right now — read through `readMessage`, because two readings once meant
 * two layouts and the whole message jumped when the block landed.
 */
import { fenceMark, splitWrittenScreens } from "../../aci/written-screen.ts"

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export const isObject = (value: unknown): value is { [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export type Component = Readonly<{ id: string; type: string }> & { readonly [key: string]: JsonValue | undefined }

export type Spec = Readonly<{
  root: string
  components: readonly Component[]
  data: Readonly<{ [key: string]: JsonValue }>
  /** The card this spec carries forward: same identity, so acts keep
   * naming one thing and the newest revision is the live one. */
  at?: string
}>

/** An act on a spec card, as it travels to the machine and back.
 * `unchanged` states the fact the surface knows and the model cannot see:
 * this press wrote what the data already held. */
export type SpecAction = Readonly<{
  name: string
  component: string
  data: Readonly<{ [key: string]: JsonValue }>
  unchanged?: boolean
  /** The tool this act ASKS FOR (§7 surface dispatch). Named by the
   * control's own action, it travels with the act: the machine runs that
   * tool without spending a pass, and the model is woken only by a fault. */
  call?: string
  args?: JsonValue
}>

const DIGEST = /sha256:[0-9a-f]{64}/

// ---------------------------------------------------------------- reading

const componentOf = (value: JsonValue): Component | undefined => {
  if (!isObject(value) || typeof value["id"] !== "string" || typeof value["type"] !== "string") return undefined
  return value as unknown as Component
}

/**
 * Charitable reading of a model-authored spec (§13 Priors first). The
 * enumerated readings: the envelope may be `screen` (ours) or `surface`
 * (the shape published under that name elsewhere); components may arrive
 * as a list or as an id-keyed map; a child may arrive as a nested object
 * instead of an id reference and is hoisted into the flat list; the ROOT
 * may be written out instead of named and hoists the same way; a missing
 * root takes the author's first entry. Anything else reads as absence — a
 * spec that cannot be read is not an interface, and the message stays
 * prose.
 */
export const readSpec = (value: JsonValue): Spec | undefined => {
  if (!isObject(value)) return undefined
  const envelope = value["screen"] ?? value["surface"]
  if (!isObject(envelope)) return undefined
  const raw = envelope["components"]
  const listed: JsonValue[] = Array.isArray(raw) ? raw : isObject(raw) ? Object.values(raw) : []
  // The whole interface may stand under `root` with no list beside it —
  // the nested form a model writes when it thinks of a UI as a tree, and
  // the shape a live tape wrote when its fence had already declared what
  // it was. Hoisting flattens it exactly as it flattens nested children.
  const written = envelope["root"]
  if (listed.length === 0 && isObject(written) && typeof written["type"] === "string") {
    listed.push(typeof written["id"] === "string" && written["id"] !== "" ? written : { ...written, id: "root" })
  }
  if (listed.length === 0) return undefined

  const components: Component[] = []
  const seen = new Set<string>()
  const hoist = (entry: JsonValue): string | undefined => {
    const component = componentOf(entry)
    if (component === undefined || seen.has(component.id)) return component?.id
    seen.add(component.id)
    const children = component["children"]
    const ids = Array.isArray(children)
      ? children
          .map((child) => (typeof child === "string" ? child : hoist(child)))
          .filter((id): id is string => id !== undefined)
      : undefined
    components.push(ids === undefined ? component : ({ ...component, children: ids } as Component))
    return component.id
  }

  // The author's own first entry is the fallback root: hoisting pushes a
  // nested child before its parent, so the stored order is not the reading
  // order and picking components[0] would root the card at a leaf.
  let first: string | undefined
  for (const entry of listed) {
    const id = hoist(entry)
    if (first === undefined && id !== undefined) first = id
  }
  if (components.length === 0) return undefined

  const rootRaw = envelope["root"]
  let root: string | undefined
  if (typeof rootRaw === "string" && seen.has(rootRaw)) root = rootRaw
  else if (isObject(rootRaw) && typeof rootRaw["type"] === "string") {
    // The root WRITTEN OUT instead of named — the same charity nested
    // children get, at the top. A live tape wrote its whole layout there,
    // and rooting at the first leaf showed one line of a full card.
    const named =
      typeof rootRaw["id"] === "string" && rootRaw["id"] !== ""
        ? rootRaw
        : { ...rootRaw, id: seen.has("root") ? `root-${String(components.length)}` : "root" }
    root = hoist(named as JsonValue)
  }
  if (root === undefined) root = first ?? components[0]!.id

  const data = isObject(envelope["data"]) ? envelope["data"] : {}
  // The card being carried forward, named in any spelling a model writes.
  const at = envelope["at"] ?? envelope["replace"] ?? envelope["update"]
  const replaces = at === undefined ? undefined : DIGEST.exec(typeof at === "string" ? at : JSON.stringify(at))?.[0]
  return replaces === undefined ? { root, components, data } : { root, components, data, at: replaces }
}

/**
 * The same envelope used as a POINTER: a screen the model already made,
 * named instead of composed. `{"screen": {"block": "sha256:…"}}` is the
 * act of showing that block, which is what the vocabulary invites, since a
 * `text/html` blob IS a screen. Components always win: a spec is composed,
 * not pointed at.
 */
export const readScreenPin = (value: JsonValue): string | undefined => {
  if (!isObject(value)) return undefined
  const envelope = value["screen"] ?? value["surface"]
  if (envelope === undefined) return undefined
  if (readSpec(value) !== undefined) return undefined
  const written = typeof envelope === "string" ? envelope : JSON.stringify(envelope)
  return DIGEST.exec(written)?.[0]
}

/**
 * The same envelope carrying ONLY DATA: a write into the model of a card
 * that already stands, named by `at`. The published shape keeps the data
 * model as its own thing precisely so an update need not re-send the tree;
 * this is the author's half of the fold the user's acts already drive.
 * Components always win — an envelope that composes is a card, not a
 * write into one.
 */
export type ScreenPatch = Readonly<{ at: string; data: Readonly<{ [key: string]: JsonValue }> }>

export const readPatch = (value: JsonValue): ScreenPatch | undefined => {
  if (!isObject(value)) return undefined
  const envelope = value["screen"] ?? value["surface"]
  if (!isObject(envelope)) return undefined
  if (readSpec(value) !== undefined) return undefined
  const data = envelope["data"]
  if (!isObject(data)) return undefined
  const named = envelope["at"] ?? envelope["block"] ?? envelope["update"] ?? envelope["replace"]
  if (named === undefined) return undefined
  const at = DIGEST.exec(typeof named === "string" ? named : JSON.stringify(named))?.[0]
  return at === undefined ? undefined : { at, data }
}

/** An interface standing in a message: composed, pointed at, or written
 * into. */
export type WrittenScreen =
  | Readonly<{ kind: "spec"; spec: Spec }>
  | Readonly<{ kind: "pin"; block: string }>
  | Readonly<{ kind: "patch"; patch: ScreenPatch }>

const writtenScreenOf = (value: JsonValue): WrittenScreen | undefined => {
  const spec = readSpec(value)
  if (spec !== undefined) return { kind: "spec", spec }
  const patch = readPatch(value)
  if (patch !== undefined) return { kind: "patch", patch }
  const block = readScreenPin(value)
  return block === undefined ? undefined : { kind: "pin", block }
}

// -------------------------------------------------------------- binding

/**
 * A path into the data, read through every spelling in use: RFC 6901
 * (`/a/b`), the bare key a control writes at, and the dotted `data.a.b`
 * form models reach for inside interpolations.
 */
const segmentsOf = (path: string): readonly string[] | undefined => {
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

/** Where a control writes its value: its own `path`, the `path` declared
 * inside its action (a model writes the destination where it writes the
 * intent), else its id. */
export const pathOf = (component: Component): string => {
  const declared = component["path"]
  if (typeof declared === "string" && declared !== "") return declared
  const action = component["action"]
  if (isObject(action) && typeof action["path"] === "string" && action["path"] !== "") return action["path"]
  return component.id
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

// -------------------------------------------------------------- folding

const merge = (
  into: { [key: string]: JsonValue },
  patch: Readonly<{ [key: string]: JsonValue }>,
): { [key: string]: JsonValue } => {
  for (const key of Object.keys(patch)) {
    const value = patch[key]!
    const standing = into[key]
    if (isObject(value) && isObject(standing)) into[key] = merge({ ...standing }, value)
    else if (value === null) delete into[key]
    else into[key] = value
  }
  return into
}

/**
 * A card's state is a FOLD over the record, never glass state: every act
 * landed for a card merges into its data, in tape order. A reload
 * re-derives the same card — the class this kills is the answered question
 * that looks unanswered after a refresh and gets answered twice.
 */
export const foldData = (
  spec: Spec,
  patches: readonly Readonly<{ [key: string]: JsonValue }>[],
): Readonly<{ [key: string]: JsonValue }> => {
  let data: { [key: string]: JsonValue } = { ...spec.data }
  for (const patch of patches) data = merge(data, patch)
  return data
}

/**
 * The patch a write at `path` makes: ONE grammar for writing and reading.
 * A raw `"/topic"` key would be written where `${/topic}` cannot read it —
 * the value would land beside the model's own data model and never appear.
 */
export const patchFor = (path: string, value: JsonValue): { [key: string]: JsonValue } => {
  const segments = segmentsOf(path)
  if (segments === undefined || segments.length === 0) return {}
  const patch: { [key: string]: JsonValue } = {}
  let cursor = patch
  for (const [index, segment] of segments.entries()) {
    if (index === segments.length - 1) cursor[segment] = value
    else {
      const nested: { [key: string]: JsonValue } = {}
      cursor[segment] = nested
      cursor = nested
    }
  }
  return patch
}

/**
 * Whether an act writes what the data already holds — a press that leaves
 * the card exactly as it was. Stated, never swallowed: a live tape showed
 * a second identical choice answered with a duplicate card, while a button
 * meaning "again" writes the same value on purpose.
 */
export const writesNothing = (
  data: Readonly<{ [key: string]: JsonValue }>,
  patch: Readonly<{ [key: string]: JsonValue }>,
): boolean => {
  for (const key of Object.keys(patch)) {
    const written = patch[key]!
    const standing = data[key]
    if (isObject(written) && isObject(standing)) {
      if (!writesNothing(standing, written)) return false
      continue
    }
    if (JSON.stringify(standing) !== JSON.stringify(written)) return false
  }
  return true
}

// ------------------------------------------------------------------ acts

/**
 * Whether a control SENDS when touched, or only writes into the card.
 *
 * A form has many controls and one moment of submission. A card that woke
 * the model on the first checkbox froze mid-fill: the reply superseded it
 * while the user was still choosing. So a control writes locally, and only
 * an explicit act travels — the shape the consensus settled on, where
 * inputs bind to the data model and only a named action notifies the agent.
 *
 * A button always sends: that is what a button is. A field sends when it is
 * submitted. Anything else sends only when its action carries a NAME — a
 * bare `{path}` states a destination, not an intent.
 */
export const sends = (component: Component): boolean => {
  if (component.type === "button" || component.type === "field") return true
  const action = component["action"]
  if (typeof action === "string" && action !== "") return true
  return isObject(action) && typeof action["name"] === "string" && action["name"] !== ""
}

/** An interface must never be a dead end: a card whose controls can only
 * write, with nothing able to send, would collect answers nobody receives.
 * Then every control sends its own touch. */
export const specHasSender = (spec: Spec): boolean => spec.components.some((component) => sends(component))

/** The act a control produces: the action's name, the control, and the
 * value it wrote at its path. The caller widens `data` to everything the
 * card has collected — a sending control carries the whole form. */
export const actionOf = (component: Component, value: JsonValue, fallbackName: string): SpecAction | undefined => {
  const action = component["action"]
  const name =
    isObject(action) && typeof action["name"] === "string"
      ? action["name"]
      : typeof action === "string"
        ? action
        : fallbackName
  if (name === "") return undefined
  const patch = patchFor(pathOf(component), value)
  // A control may ask for a TOOL by name; the args ride as written, and
  // absence is simply an act that wakes the model as always.
  const call = isObject(action) && typeof action["call"] === "string" && action["call"] !== "" ? action["call"] : undefined
  const args = isObject(action) ? action["args"] : undefined
  return {
    name,
    component: component.id,
    data: Object.keys(patch).length > 0 ? patch : { [component.id]: value },
    ...(call !== undefined ? { call } : {}),
    ...(call !== undefined && args !== undefined ? { args } : {}),
  }
}

/**
 * The act as it TRAVELS: the control's own write laid over the whole form
 * as the card stands. A live tape paid for the difference — a submit
 * carried one typed name, and the model, reading the promise the surface
 * gives it ("everything collected so far — the whole form"), told the user
 * the untouched controls had come along too. What the surface SHOWS is
 * what the act reports.
 */
export const actAt = (
  component: Component,
  value: JsonValue,
  fallbackName: string,
  shown: Readonly<{ [key: string]: JsonValue }>,
): SpecAction | undefined => {
  const action = actionOf(component, value, fallbackName)
  return action === undefined ? undefined : { ...action, data: { ...shown, ...action.data } }
}

// -------------------------------------------------------- message reading

/** The complete object starting at `start`, however many lines it spans:
 * braces counted, string contents skipped. Absent when it never closes —
 * an interface still being written is not yet an interface. */
const objectAt = (text: string, start: number): string | undefined => {
  if (text[start] !== "{") return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let at = start; at < text.length; at += 1) {
    const character = text[at]!
    if (inString) {
      if (escaped) escaped = false
      else if (character === "\\") escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') inString = true
    else if (character === "{") depth += 1
    else if (character === "}") {
      depth -= 1
      if (depth === 0) return text.slice(start, at + 1)
    }
  }
  return undefined
}

/**
 * Fence residue around an interface written bare. Providers mangle their
 * own markup — a live tape carried `json` on its own line where the
 * opening fence should have been, and a closing fence after the object —
 * and the wrapper is machinery either way: cutting the interface out must
 * cut the broken fence with it, or the chat shows its rubble.
 */
const RESIDUE_BEFORE = /[ \t]*(?:`{3,}[^\n`]*|json|JSON)[ \t]*\n?$/
const RESIDUE_AFTER = /^[ \t]*\n?[ \t]*`{3,}[a-z]*[ \t]*(?:\n|$)/

/** A fence marker at the very end of the text, with no newline after it.
 * Held back only when it OPENS something: a marker that closes a fence
 * already standing open is complete as written, and hiding it would leave
 * every message that ends in a code block reading as unfinished. */
const TRAILING_FENCE = /(?:^|\n)[ \t]*`{1,3}[^\n`]*$/
const FENCE_LINE = /^[ \t]*`{3}/gm
/** The wrapper around a held-back tail: its marker line is not content. */
const FENCE_OPENING = /^\s*`{3}[^\n]*\n/

const settledText = (text: string): string => {
  let body = text
  // A fence MARKER still being typed: until its line ends, nobody knows
  // whether it opens a page (```html screen) or ordinary code. A marker
  // that CLOSES a fence already open is complete as written — hiding it
  // would leave every message ending in code reading as unfinished.
  const trailing = TRAILING_FENCE.exec(body)
  if (trailing !== null && (body.slice(0, trailing.index).match(FENCE_LINE) ?? []).length % 2 === 0) {
    body = body.slice(0, trailing.index)
  }
  // An OPEN fence that may hold an interface — ```json, or the bare fence
  // providers mangle their own markup into — waits with its marker: it is
  // the wrapper of an envelope still being written, not a line of chat.
  // Every other language streams as the code it plainly is.
  let opened: number | undefined
  let at = 0
  for (const line of body.split("\n")) {
    const marker = /^[ \t]*`{3}(.*)$/.exec(line)
    if (marker !== null) {
      const info = marker[1]!.trim()
      const holds = /^(json)?$/i.test(info) || fenceMark(info) === "interface"
      opened = opened === undefined ? (holds ? at : -1) : undefined
    }
    at += line.length + 1
  }
  if (opened !== undefined && opened >= 0) return body.slice(0, opened)
  // An object begun at a line start and not closed. It waits only inside
  // the interface window, so a long JSON example the model is merely
  // showing keeps streaming as the code it is.
  let begun: number | undefined
  for (const start of body.matchAll(/^[ \t]*\{/gm)) {
    if (start.index === undefined) continue
    const opening = body.indexOf("{", start.index)
    if (objectAt(body, opening) === undefined && body.length - opening <= INTERFACE_WINDOW) begun = opening
  }
  return begun === undefined ? body : body.slice(0, begun)
}

/** An interface being written, recognized before it is finished. The
 * window is bounded so ordinary JSON the model is merely showing keeps
 * streaming as the code it is. */
const INTERFACE_WINDOW = 400
const SPEC_OPENING = /^\s*\{[\s\S]{0,400}?"(?:screen|surface)"\s*:/

/**
 * How a message reads — the ONE reading both projections use, streaming
 * and settled alike. Two readings meant two layouts: the transient joined
 * the prose into a single bubble with the card after it while the settled
 * feed split it around the card, and the whole message jumped the moment
 * the block landed.
 *
 * An interface stands in the model's own words — the whole message text,
 * ONE fenced json block, or bare on its own line however many lines it
 * spans — because that is the only road it has: a pass folds into text and
 * media parts, and no model can author a JSON part. A PAGE stands the same
 * way, as a fence marked `screen` (aci/written-screen.ts, the machine's own
 * reader): the two lanes must cost a model the same, or the cheap one is
 * the only one it uses.
 *
 * A message reads as an ordered list of SEGMENTS, because that is what the
 * settled record is — text parts and blob parts in the order they were
 * written. The words KEEP THEIR SIDE: a model writes what it is about to
 * show, then shows it, then says what to do with it. The FIRST envelope
 * wins and later ones stay words — a rule that answered the second
 * differently would move a card as the second one closed, which is the
 * drift this reader exists to end. `building` means the tail is unfinished:
 * something has begun and not closed, so there is nothing to draw for it
 * yet and no words follow it.
 */
export type Segment =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "card"; spec: Spec }>
  | Readonly<{ kind: "pin"; block: string }>
  | Readonly<{ kind: "page"; html: string }>
  /** A write into a card that already stands: it draws no row of its own —
   * what it changes is the card it names. */
  | Readonly<{ kind: "patch"; patch: ScreenPatch }>
  /** A fence that DECLARED an interface and does not hold one. Its source
   * is machinery and must not stand in the chat as words; the author is
   * told by the machine, and the reader is told plainly that something was
   * meant to be here. */
  | Readonly<{ kind: "unreadable" }>

export type MessageView = Readonly<{ segments: readonly Segment[]; building: boolean }>

type Candidate = Readonly<{ start: number; content: number; fenced: boolean; declared?: boolean }>

type RunView = Readonly<{ segments: readonly Segment[]; building: boolean; claimed: boolean }>

const words = (text: string): readonly Segment[] => (text.trim() === "" ? [] : [{ kind: "text", text: text.trim() }])

/**
 * One run of words, read for the interface it may carry. `claimed` says an
 * interface already stands earlier in this message: what follows is the
 * model documenting the shape, and stays words.
 */
const readRun = (text: string, claimed: boolean): RunView => {
  if (claimed) return { segments: words(text), building: false, claimed }
  const candidates: Candidate[] = []
  // A fence opening carries whatever its author put there — a language,
  // a title, the machine's own screen mark — and it is ONE fence either way.
  for (const opening of text.matchAll(/```[^\n`]*\n/g)) {
    if (opening.index === undefined) continue
    const from = opening.index + opening[0].length
    const close = text.indexOf("```", from)
    // A fence that DECLARED itself an interface is one whatever its body
    // looks like: the declaration is the type, and demanding the envelope
    // key on top of it is ceremony a model will skip — a live tape marked
    // its fence and wrote the spec's body bare.
    const declared = fenceMark(opening[0].slice(3).trim()) === "interface"
    if (declared || SPEC_OPENING.test(close === -1 ? text.slice(from) : text.slice(from, close))) {
      candidates.push({ start: opening.index, content: from, fenced: true, declared })
    }
  }
  for (const start of text.matchAll(/^[ \t]*\{/gm)) {
    if (start.index === undefined) continue
    if (!SPEC_OPENING.test(text.slice(start.index))) continue
    candidates.push({ start: start.index, content: text.indexOf("{", start.index), fenced: false })
  }

  /** What a candidate turns out to be: an interface, ordinary text, or
   * still unfinished (undefined). */
  const read = (
    candidate: Candidate,
  ): Readonly<{ screen?: WrittenScreen; end: number; broken?: boolean }> | undefined => {
    const close = candidate.fenced ? text.indexOf("```", candidate.content) : -1
    if (candidate.fenced && close === -1) return undefined
    const source = candidate.fenced ? text.slice(candidate.content, close) : objectAt(text, candidate.content)
    if (source === undefined) return undefined
    const end = candidate.fenced ? close + 3 : candidate.content + source.length
    try {
      const value = JSON.parse(source) as JsonValue
      const screen =
        writtenScreenOf(value) ??
        // The fence already said "screen": the envelope key inside it is
        // redundant, and a model that skipped it still wrote an interface.
        (candidate.declared === true ? writtenScreenOf({ screen: value }) : undefined)
      return screen === undefined ? { end } : { screen, end }
    } catch {
      // The one failure the machine can judge too, and does: a declared
      // fence whose body is not valid JSON. Both sides answer it the same
      // way — the chat shows a gap, the author gets the parser's words.
      return { end, broken: true }
    }
  }

  let first: Readonly<{ candidate: Candidate; screen: WrittenScreen; end: number }> | undefined
  let consumed = 0
  for (const candidate of [...candidates].sort((a, b) => a.start - b.start)) {
    // A fenced interface and the bare object inside it are ONE candidate:
    // reading both read a single card twice.
    if (candidate.start < consumed) continue
    const outcome = read(candidate)
    // Still being written, and nothing has been read yet: there is nothing
    // to draw, and the words after it are not written.
    if (outcome === undefined) {
      return { segments: words(text.slice(0, candidate.start)), building: true, claimed }
    }
    consumed = outcome.end
    if (outcome.screen === undefined) {
      // A DECLARED interface that cannot be read is not prose: printing its
      // source would put machinery in the chat under words that promised a
      // card. It stands as a plain gap, and the machine tells its author.
      if (candidate.declared === true && outcome.broken === true) {
        const before = text.slice(0, candidate.start).replace(RESIDUE_BEFORE, "")
        const rest = readRun(text.slice(outcome.end).replace(RESIDUE_AFTER, ""), claimed)
        return {
          segments: [...words(before), { kind: "unreadable" }, ...rest.segments],
          building: rest.building,
          claimed: rest.claimed,
        }
      }
      continue
    }
    first = { candidate, screen: outcome.screen, end: outcome.end }
    break
  }
  if (first === undefined) return { segments: words(text), building: false, claimed }

  const before = text.slice(0, first.candidate.start).replace(RESIDUE_BEFORE, "")
  const after = text.slice(first.end).replace(RESIDUE_AFTER, "")
  const interface_: Segment =
    first.screen.kind === "spec"
      ? { kind: "card", spec: first.screen.spec }
      : first.screen.kind === "patch"
        ? { kind: "patch", patch: first.screen.patch }
        : { kind: "pin", block: first.screen.block }
  return { segments: [...words(before), interface_, ...words(after)], building: false, claimed: true }
}

/**
 * The whole message: pages leave the words where they were written, and
 * each remaining run is read for the one interface it may carry.
 */
export const readMessage = (text: string): MessageView => {
  const body = settledText(text)
  const segments: Segment[] = []
  let claimed = false
  for (const run of splitWrittenScreens(body)) {
    if (run.kind === "screen") {
      segments.push({ kind: "page", html: run.html })
      continue
    }
    // A page still being written: the document must not stream into the
    // chat as prose, and nothing stands after an unfinished tail.
    if (run.kind === "opening") return { segments, building: true }
    const view = readRun(run.text, claimed)
    segments.push(...view.segments)
    claimed = view.claimed
    if (view.building) return { segments, building: true }
  }
  // The tail that has not settled yet: an interface may be opening there,
  // and the surface says so instead of drawing half an envelope.
  // An interface already standing is not un-done by a later look-alike:
  // the model is documenting the shape it just used.
  const tail = text.slice(body.length).replace(FENCE_OPENING, "")
  return { segments, building: !claimed && SPEC_OPENING.test(tail) }
}
