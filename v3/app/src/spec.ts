/**
 * WHAT A SPEC IS: the card's contract, and nothing else. An interface the
 * model composes over the display's catalog — its envelope, the acts it
 * produces, and the fold that gives every card its state. How a written
 * property BINDS lives in spec-binding.ts; how a message TEXT reads lives
 * in message-view.ts. The three change on different tapes.
 *
 * The shape follows the agent-composed-UI consensus (A2UI): a FLAT
 * component list with id references beside a separate data model, values
 * bound by JSON Pointer. What that consensus calls a surfaceId we already
 * have: the block the spec stands on. Identity is the record's, never a
 * session's.
 */
import { type JsonValue, isObject } from "./json.ts"
import { segmentsOf } from "./spec-binding.ts"

export { type JsonValue, isObject } from "./json.ts"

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

export const writtenScreenOf = (value: JsonValue): WrittenScreen | undefined => {
  const spec = readSpec(value)
  if (spec !== undefined) return { kind: "spec", spec }
  const patch = readPatch(value)
  if (patch !== undefined) return { kind: "patch", patch }
  const block = readScreenPin(value)
  return block === undefined ? undefined : { kind: "pin", block }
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
