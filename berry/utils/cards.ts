import { errorMessage } from "./errors.cjs"
import type { Json } from "./json.ts"
import { record } from "./objects.ts"
import { parseJson } from "./parse-json.cjs"
import { normalUse, SECRET_NAME } from "./secret-names.ts"

/** The cards a reply draws in the feed: one grammar, read by one pure reading that serves the composition's model
 * door and Glass alike. A card fence holds one JSON object `{state?, root}`: `state` seeds the card's own model of
 * state, `root` is a tree of elements `{type, props, children?, visible?, repeat?, on?}` whose types come from the
 * catalogue below. Props may hold expressions over the state (`$state`, `$bindState`, `$item`, `$index`,
 * `$bindItem`, `$cond/$then/$else`, `$template`); `visible` is a condition; `repeat` draws the children once per
 * entry of a state array; `on` binds a component's events to actions (`setState`, `pushState`, `removeState` on the
 * card's state, `report` out through the screen report door). The grammar and its spellings are json-render's
 * (vercel-labs/json-render 0.21, studied whole on 2026-09-22), because models already hold that prior; the laws
 * around it are Berry's: the card's state is the client's draft, the record holds only the reports, and a report
 * carries the state marks it made so the record replays into the draft (utils/card-state.ts). The door refuses a
 * fence that does not read, naming what to fix, so a person sees a card or nothing and never its JSON. */

export const BOUNDS = Object.freeze({ fence: 32_768, depth: 8, elements: 64, text: 4000, label: 200, entries: 24, rows: 100, columns: 8, series: 6, lines: 12, depthOfValue: 6 })
export const ACTIONS = ["setState", "pushState", "removeState", "report"] as const
export const EXPRESSIONS = ["$state", "$bindState", "$item", "$index", "$bindItem", "$cond", "$template"] as const
export const CONDITION_OPERATORS = ["eq", "neq", "gt", "gte", "lt", "lte"] as const
/** The paths the record projects into the card's state: the last report and every report, never the client's. */
export const REPORT_PATH = "/report"
export const REPORTS_PATH = "/reports"

type Fields = Readonly<{ [key: string]: Json }>
const isObject = (value: unknown): value is Fields => record(value) !== undefined
const fault = (message: string): never => { throw new Error(message) }

/** A prop's shape in the catalogue: what a literal must be, whether an expression may stand there, and whether a
 * two-way binding may. The seed's catalogue lines are rendered from these shapes (`catalogPrompt`). */
export type Shape = Readonly<{
  kind: "string" | "text" | "number" | "boolean" | "enum" | "strings" | "numbers" | "options" | "columns" | "rows" | "facts" | "steps" | "checks" | "series" | "path"
  values?: readonly string[]
  required?: boolean
  /** The prop takes `$bindState`/`$bindItem`: the component writes it back. */
  bind?: boolean
  min?: number
  max?: number
}>
export type Component = Readonly<{ description: string; props: Readonly<Record<string, Shape>>; children?: boolean; events?: readonly string[] }>

const s = (extra: Partial<Shape> = {}): Shape => ({ kind: "string", ...extra })
const e = (values: readonly string[], extra: Partial<Shape> = {}): Shape => ({ kind: "enum", values, ...extra })
const n = (extra: Partial<Shape> = {}): Shape => ({ kind: "number", ...extra })
const b = (extra: Partial<Shape> = {}): Shape => ({ kind: "boolean", ...extra })
export const TONES = ["info", "success", "warning", "danger"] as const
export const TRENDS = ["up", "down", "flat"] as const
export const STEP_STATES = ["done", "active", "todo", "failed"] as const
export const CHART_KINDS = ["bar", "line", "pie"] as const
export const INPUT_KINDS = ["text", "number", "secret", "email", "phone", "url", "date", "time"] as const
export const CHECK_TYPES = ["required", "email", "url", "min", "max", "minLength", "maxLength", "pattern"] as const
/** The icons a card may name, by their Ionicons names: a bounded set, so a name is never a guess. */
export const ICONS = ["star", "heart", "checkmark", "close", "add", "remove", "search", "calendar", "time", "location", "mail", "call", "person", "people", "home", "car", "airplane", "train", "bed", "restaurant", "cart", "card", "cash", "gift", "camera", "image", "document", "folder", "link", "globe", "cloud", "sunny", "rainy", "flash", "alert-circle", "information-circle", "help-circle", "warning", "settings", "notifications", "bookmark", "flag", "trophy", "medal", "musical-notes", "game-controller", "fitness", "leaf", "paw", "arrow-forward", "arrow-back", "arrow-up", "arrow-down", "chevron-forward", "chevron-down", "refresh", "download", "share", "trash", "pencil", "lock-closed", "eye", "thumbs-up", "thumbs-down"] as const

const ITEM_PROPS = { title: s({ required: true }), detail: s({ kind: "text" }), meta: s(), badge: s(), image: s({ max: 2048 }) }

/** The catalogue: every type a card may hold, its props and their shapes, whether it holds children, and the events
 * it emits. Descriptions are the model's instructions, so they say when to use a component and how. */
export const CATALOG: Readonly<Record<string, Component>> = {
  stack: { description: "Flex container. Vertical by default; horizontal for a row of chips, buttons or metrics.", props: { direction: e(["vertical", "horizontal"]), gap: e(["none", "sm", "md", "lg"]), align: e(["start", "center", "end", "stretch"]), justify: e(["start", "center", "end", "between"]), wrap: b() }, children: true },
  grid: { description: "Grid of 1 to 3 columns for metrics, tiles or cards side by side.", props: { columns: n({ min: 1, max: 3 }), gap: e(["none", "sm", "md", "lg"]) }, children: true },
  section: { description: "A titled panel inside the card, for grouping. Never nest a section in a section.", props: { title: s(), description: s({ kind: "text" }) }, children: true },
  divider: { description: "A thin line between parts.", props: {} },
  tabs: { description: "Tab bar over its tab children: only the tab whose value matches the bound value shows. Bind value with $bindState.", props: { value: s({ bind: true }) }, children: true, events: ["change"] },
  tab: { description: "One tab of a tabs element: its label and its value, its children shown while active.", props: { value: s({ required: true }), label: s({ required: true }) }, children: true },
  details: { description: "A collapsed section with a title the person opens; put long text or secondary content inside.", props: { title: s({ required: true }), open: b() }, children: true },
  heading: { description: "Heading text; level 1 largest, 3 smallest.", props: { text: s({ required: true }), level: n({ min: 1, max: 3 }) } },
  text: { description: "Body text. In a repeat, use {\"$template\": \"${name} · ${price}\"} to interpolate item fields.", props: { text: s({ kind: "text", required: true }), variant: e(["body", "caption", "muted", "strong"]), align: e(["start", "center", "end"]) } },
  note: { description: "Highlighted note with a tone: info, success, warning or danger.", props: { text: s({ kind: "text", required: true }), title: s(), tone: e(TONES) } },
  image: { description: "An image from a file address you were given (sha256:…) or a web address (https://…).", props: { src: s({ required: true, max: 2048 }), alt: s(), height: n({ min: 40, max: 600 }), round: b() } },
  avatar: { description: "A person's picture or initials.", props: { name: s({ required: true }), src: s({ max: 2048 }), size: e(["sm", "md", "lg"]) } },
  badge: { description: "Small status label.", props: { text: s({ required: true }), tone: e(TONES) } },
  icon: { description: `An icon by name, never an emoji. Names: ${ICONS.join(", ")}.`, props: { name: e(ICONS, { required: true }), tone: e([...TONES, "muted"]), size: e(["sm", "md", "lg"]) } },
  metric: { description: "A key number with its label and unit, optional delta with trend up, down or flat.", props: { label: s({ required: true }), value: s({ required: true }), unit: s(), delta: s(), trend: e(TRENDS), note: s() } },
  facts: { description: "Label and value pairs, one per line.", props: { items: { kind: "facts", required: true } } },
  table: { description: "Columnar data: columns name keys of the row objects; rows are objects or {\"$state\": \"/path\"}. Never fake a table with stacks. An action label makes every row tappable, said of the row to the person; its select event runs with the row as $item.", props: { columns: { kind: "columns", required: true }, rows: { kind: "rows", required: true }, action: s() }, events: ["select"] },
  row: { description: "A list row: title, detail, meta on the right, badge, image. Repeat a row over a state array for lists. Bind on.press for a tappable row.", props: ITEM_PROPS, events: ["press"] },
  progress: { description: "Progress bar, value from 0 to 1.", props: { label: s(), value: n({ required: true, min: 0, max: 1 }), text: s() } },
  steps: { description: "Steps of a plan with their states.", props: { items: { kind: "steps", required: true } } },
  chart: { description: "Bar, line or pie chart drawn from numbers you hold, with their unit; values or series of values over the labels. A tap on a bar or point runs on.press with {label, value, index} as $item.", props: { kind: e(CHART_KINDS), title: s(), unit: s(), labels: { kind: "strings", required: true }, values: { kind: "numbers" }, series: { kind: "series" } }, events: ["press"] },
  rating: { description: "Stars, 1 to max; readonly shows a value, otherwise the person picks. Bind value with $bindState.", props: { value: n({ bind: true, min: 0 }), max: n({ min: 1, max: 10 }), label: s(), readonly: b() }, events: ["change"] },
  input: { description: "One-line or multi-line text entry by kind: text, number, secret, email, phone, url, date, time. Bind value with $bindState; add checks. A secret field sets a key of the machine: name (UPPER_SNAKE, the {secret:NAME} handle) and uses (https origins, mcp:<server>, exec); what the person types goes to the key store when the card reports, never into the card's state or the record, and a bound value then reads {\"secret\": NAME}.", props: { label: s(), kind: e(INPUT_KINDS), value: s({ bind: true }), placeholder: s(), lines: n({ min: 1, max: BOUNDS.lines }), hint: s(), checks: { kind: "checks" }, name: s({ max: 64 }), uses: { kind: "strings" } }, events: ["change", "submit"] },
  chips: { description: "Options as chips; single choice, or several with multiple. Bind value with $bindState (a string, or an array with multiple).", props: { label: s(), options: { kind: "options", required: true }, value: { kind: "string", bind: true }, multiple: b(), hint: s(), checks: { kind: "checks" } }, events: ["change"] },
  switch: { description: "On/off switch with a label. Bind checked with $bindState.", props: { label: s({ required: true }), checked: b({ bind: true }) }, events: ["change"] },
  checkbox: { description: "A checkbox with a label. Bind checked with $bindState or, in a repeat, $bindItem.", props: { label: s({ required: true }), checked: b({ bind: true }) }, events: ["change"] },
  slider: { description: "A number within min and max by step. Bind value with $bindState.", props: { label: s(), min: n({ required: true }), max: n({ required: true }), step: n({ min: 0 }), value: n({ bind: true }), unit: s() }, events: ["change"] },
  button: { description: "A button. Bind on.press to setState for local changes or to report to answer; add confirm for a dangerous act.", props: { label: s({ required: true }), variant: e(["primary", "secondary", "danger", "ghost"]), icon: e(ICONS), disabled: b({ bind: false }) }, events: ["press"] },
  link: { description: "A link the person opens: https://…, a file sha256:…, a screen screen:sha256:… or a conversation session:sha256:….", props: { label: s({ required: true }), href: s({ required: true, max: 2048 }) } },
}
export const COMPONENTS = Object.keys(CATALOG)

export type Element = Readonly<{ type: string; props: Fields; children: readonly Element[]; visible?: Json; repeat?: Readonly<{ statePath: Json; key?: string }>; on?: Readonly<Record<string, readonly Binding[]>> }>
export type Binding = Readonly<{ action: (typeof ACTIONS)[number]; params: Fields; confirm?: Readonly<{ title: string; message?: string; danger: boolean }> }>
export type CardSpec = Readonly<{ state: Fields; root: Element }>

const text = (value: Json | undefined, name: string, max: number = BOUNDS.text): string => {
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  if (typeof value !== "string" || value.trim() === "") return fault(`"${name}" must be a non-empty string`)
  return value.length > max ? fault(`"${name}" is over ${max} characters`) : value
}
const number = (value: Json | undefined, name: string): number => typeof value === "number" && Number.isFinite(value) ? value : fault(`"${name}" must be a number`)
const object = (value: Json | undefined, what: string): Fields => isObject(value) ? value : fault(`${what} must be a JSON object`)
const array = (value: Json | undefined, name: string, bound: number): readonly Json[] => {
  if (!Array.isArray(value) || value.length === 0) return fault(`"${name}" must be a non-empty array`)
  return value.length > bound ? fault(`"${name}" holds ${value.length} entries, over the bound of ${bound}`) : value as readonly Json[]
}
const each = <T>(value: Json | undefined, name: string, bound: number, read: (member: Json, at: number) => T): readonly T[] =>
  array(value, name, bound).map((member, at) => { try { return read(member, at) } catch (error) { throw new Error(`${name} ${at + 1}: ${errorMessage(error)}`) } })
const POINTER = /^(\/[^/]*)+$/
/** A JSON Pointer into the card's state: absolute, RFC 6901. */
export const pointer = (value: Json | undefined, name: string): string => typeof value === "string" && POINTER.test(value) ? value : fault(`"${name}" must be a JSON Pointer like "/form/email"`)
const relative = (value: Json | undefined, name: string): string => typeof value === "string" && /^[^/][^]*$|^$/.test(value) ? value : fault(`"${name}" must be a field of the current item like "title", or "" for the item itself`)

/** Whether a value is an expression object, and that it is well-formed if so. */
export const expression = (value: Json, bindable: boolean, where: string): boolean => {
  if (!isObject(value)) return false
  const keys = Object.keys(value).filter(key => key.startsWith("$"))
  if (keys.length === 0) return false
  if ("$state" in value) { pointer(value["$state"], `${where}.$state`); return true }
  if ("$bindState" in value) { if (!bindable) fault(`${where} takes no $bindState: bind a value, checked or pressed prop`); pointer(value["$bindState"], `${where}.$bindState`); return true }
  if ("$item" in value) { relative(value["$item"], `${where}.$item`); return true }
  if ("$bindItem" in value) { if (!bindable) fault(`${where} takes no $bindItem`); relative(value["$bindItem"], `${where}.$bindItem`); return true }
  if ("$index" in value) { if (value["$index"] !== true) fault(`${where}.$index must be true`); return true }
  if ("$template" in value) { text(value["$template"], `${where}.$template`); return true }
  if ("$cond" in value) { condition(value["$cond"], `${where}.$cond`); if (!("$then" in value)) fault(`${where} needs "$then" beside "$cond"`); return true }
  return fault(`${where} holds an unknown expression ${keys.join(", ")}: the expressions are ${EXPRESSIONS.join(", ")}`)
}

/** A visibility condition in json-render's grammar: a boolean, one condition object with one operator, an array of
 * them (all must hold), or $and / $or of conditions. */
export const condition = (value: Json | undefined, where: string): void => {
  if (typeof value === "boolean") return
  if (Array.isArray(value)) { value.forEach((member, at) => { if (typeof member === "boolean" || Array.isArray(member) || (isObject(member) && ("$and" in member || "$or" in member))) fault(`${where}[${at}] must be one condition object; use $and or $or to nest`); condition(member as Json, `${where}[${at}]`) }); return }
  const held = object(value, where)
  if ("$and" in held || "$or" in held) { const key = "$and" in held ? "$and" : "$or"; each(held[key], `${where}.${key}`, BOUNDS.entries, member => condition(member, `${where}.${key}`)); return }
  const subjects = ["$state", "$item", "$index"].filter(key => key in held)
  if (subjects.length !== 1) return fault(`${where} must use exactly one of $state, $item or $index`)
  if ("$state" in held) pointer(held["$state"], `${where}.$state`)
  if ("$item" in held) relative(held["$item"], `${where}.$item`)
  if ("$index" in held && held["$index"] !== true) fault(`${where}.$index must be true`)
  const operators = CONDITION_OPERATORS.filter(key => key in held)
  if (operators.length > 1) fault(`${where} uses ${operators.join(" and ")}: one operator per condition`)
  for (const key of Object.keys(held)) if (!["$state", "$item", "$index", "not", ...CONDITION_OPERATORS].includes(key)) fault(`${where} holds an unknown key "${key}"`)
  if ("not" in held && held["not"] !== true) fault(`${where}.not must be true`)
}

const optionOf = (member: Json): Json => {
  if (typeof member === "string" || typeof member === "number") { const held = text(member, "option", BOUNDS.label); return { label: held, value: held } }
  const held = object(member, 'an option (a string or {"label", "value", "detail"})')
  const label = "label" in held ? text(held["label"], "label", BOUNDS.label) : undefined, value = "value" in held ? text(held["value"], "value", BOUNDS.label) : undefined
  if (label === undefined && value === undefined) fault('an option needs "label" or "value"')
  return { label: label ?? value!, value: value ?? label!, ...("detail" in held ? { detail: text(held["detail"], "detail", BOUNDS.label) } : {}) }
}

/** A prop's literal value read to its normal form by its shape. Expressions are checked by `expression` first. */
const literal = (value: Json, shape: Shape, name: string): Json => {
  switch (shape.kind) {
    case "string": return text(value, name, shape.max ?? BOUNDS.label)
    case "text": return text(value, name, shape.max ?? BOUNDS.text)
    case "number": { const held = number(value, name); if (shape.min !== undefined && held < shape.min) fault(`"${name}" is below ${shape.min}`); if (shape.max !== undefined && held > shape.max) fault(`"${name}" is above ${shape.max}`); return held }
    case "boolean": return typeof value === "boolean" ? value : fault(`"${name}" must be true or false`)
    case "enum": return shape.values!.some(known => known === value) ? value : fault(`"${name}" is ${JSON.stringify(value)}: the ${name}s are ${shape.values!.join(", ")}`)
    case "strings": return each(value, name, BOUNDS.rows, (member, at) => text(member, `${name} ${at + 1}`, BOUNDS.label))
    case "numbers": return each(value, name, BOUNDS.rows, (member, at) => number(member, `${name} ${at + 1}`))
    case "options": return each(value, name, BOUNDS.entries, optionOf)
    case "columns": return each(value, name, BOUNDS.columns, member => {
      if (typeof member === "string") return { key: text(member, "column", BOUNDS.label), label: member, align: "start" }
      const held = object(member, 'a column (a key or {"key", "label", "align"})')
      return { key: text(held["key"], "key", BOUNDS.label), label: "label" in held ? text(held["label"], "label", BOUNDS.label) : text(held["key"], "key", BOUNDS.label), align: "align" in held ? literal(held["align"]!, e(["start", "end"]), "align") : "start" }
    })
    case "rows": return each(value, name, BOUNDS.rows, member => object(member, "a row (an object keyed by the column keys)"))
    case "facts": return each(value, name, BOUNDS.entries, member => { const held = object(member, 'a fact ({"label", "value"})'); return { label: text(held["label"], "label", BOUNDS.label), value: text(held["value"], "value") } })
    case "steps": return each(value, name, BOUNDS.entries, member => {
      if (typeof member === "string") return { label: text(member, "step", BOUNDS.label), state: "todo" }
      const held = object(member, 'a step (a label or {"label", "detail", "state"})')
      return { label: text(held["label"], "label", BOUNDS.label), state: "state" in held ? literal(held["state"]!, e(STEP_STATES), "state") : "todo", ...("detail" in held ? { detail: text(held["detail"], "detail") } : {}) }
    })
    case "checks": return each(value, name, BOUNDS.entries, member => {
      const held = object(member, 'a check ({"type", "message", "args"})'), type = literal(held["type"]!, e(CHECK_TYPES), "type") as string
      const args = "args" in held ? object(held["args"], "args") : {}
      if (["min", "max", "minLength", "maxLength"].includes(type) && typeof args["value"] !== "number") fault(`a ${type} check needs args.value, a number`)
      if (type === "pattern") { const source = text(args["value"], "args.value", 500); try { new RegExp(source, "u") } catch { fault(`a pattern check's args.value is not a regular expression: ${source}`) } }
      return { type, args, ...("message" in held ? { message: text(held["message"], "message", BOUNDS.label) } : {}) }
    })
    case "series": return each(value, name, BOUNDS.series, member => { const held = object(member, 'a series ({"name", "values"})'); return { name: "name" in held ? text(held["name"], "name", BOUNDS.label) : "", values: each(held["values"], "values", BOUNDS.rows, (point, at) => number(point, `value ${at + 1}`)) } })
    case "path": return pointer(value, name)
  }
}

const binding = (value: Json, where: string): Binding => {
  const held = object(value, `${where} (an action binding {"action", "params"})`)
  const action = ACTIONS.find(known => known === held["action"]) ?? fault(`${where}.action is ${JSON.stringify(held["action"])}: the actions are ${ACTIONS.join(", ")}`)
  const params = "params" in held ? object(held["params"], `${where}.params`) : {}
  for (const key of Object.keys(held)) if (!["action", "params", "confirm"].includes(key)) fault(`${where} holds an unknown key "${key}"`)
  const path = (name: string): void => { const value = params[name]; if (!(isObject(value) && "$item" in value)) pointer(value, `${where}.params.${name}`); else relative(value["$item"], `${where}.params.${name}.$item`) }
  switch (action) {
    case "setState": path("statePath"); if (!("value" in params)) fault(`${where}.params needs "value"`); value_(params["value"]!, `${where}.params.value`); break
    case "pushState": path("statePath"); if (!("value" in params)) fault(`${where}.params needs "value"`); value_(params["value"]!, `${where}.params.value`); if ("clearStatePath" in params) pointer(params["clearStatePath"], `${where}.params.clearStatePath`); break
    case "removeState": path("statePath"); if (!(isObject(params["index"]) && "$index" in params["index"]) && typeof params["index"] !== "number") fault(`${where}.params.index must be a number or {"$index": true}`); break
    case "report": {
      if (!("event" in params)) fault(`${where}.params needs "event", the answer the machine records`)
      value_(params["event"]!, `${where}.params.event`)
      if ("set" in params) each(params["set"], `${where}.params.set`, BOUNDS.entries, member => { const mark = object(member, 'a mark ({"statePath", "value"})'); if (!(isObject(mark["statePath"]) && "$item" in mark["statePath"])) pointer(mark["statePath"], `${where}.params.set.statePath`); if (!("value" in mark)) fault(`${where}.params.set needs "value"`); value_(mark["value"]!, `${where}.params.set.value`) })
      for (const key of Object.keys(params)) if (!["event", "set"].includes(key)) fault(`${where}.params holds an unknown key "${key}": report takes event and set`)
      break
    }
  }
  const confirm = "confirm" in held ? (() => { const held_ = object(held["confirm"], `${where}.confirm`); return { title: text(held_["title"], `${where}.confirm.title`, BOUNDS.label), danger: held_["danger"] === true, ...("message" in held_ ? { message: text(held_["message"], `${where}.confirm.message`) } : {}) } })() : undefined
  return { action, params, ...(confirm === undefined ? {} : { confirm }) }
}

/** A value that may hold expressions anywhere inside it (action params, marks): checked, bounded in depth. */
const value_ = (value: Json, where: string, depth = 0): void => {
  if (depth > BOUNDS.depthOfValue) fault(`${where} nests deeper than ${BOUNDS.depthOfValue}`)
  if (Array.isArray(value)) { value.forEach((member, at) => value_(member as Json, `${where}[${at}]`, depth + 1)); return }
  if (!isObject(value)) return
  if (expression(value, false, where)) return
  for (const [key, member] of Object.entries(value)) value_(member, `${where}.${key}`, depth + 1)
}

/** A secret field's law, read at the model door: it names the key it sets and where that key may be used, and its value
 * is never given or held by the card. A value the card held would ride a report into the record, which keeps every
 * byte for good (Stan staging trace 2026-09-23: a card's secret field reported what the person typed). */
const secretField = (props: Readonly<Record<string, Json>>, given: Fields, where: string): void => {
  if (props["kind"] !== "secret") {
    if ("name" in props || "uses" in props) fault(`${where}.props: name and uses belong to a secret field (kind "secret")`)
    return
  }
  const name = props["name"]
  if (typeof name !== "string" || !SECRET_NAME.test(name)) fault(`${where}.props.name: a secret field names the key it sets, upper snake case (GITHUB_TOKEN), the word its {secret:NAME} handle uses`)
  if ("value" in given && !(isObject(given["value"]) && "$bindState" in given["value"])) fault(`${where}.props.value: a secret field's value is never given; bind it with $bindState to learn {"secret": NAME} once the key is stored`)
  const uses = props["uses"]
  if (Array.isArray(uses)) uses.forEach((use, at) => { if (typeof use !== "string" || normalUse(use) === undefined) fault(`${where}.props.uses ${at + 1}: a use is an https origin (https://api.example.com), mcp:<server> or exec`) })
}

const element = (value: Json, where: string, depth: number, count: { n: number }): Element => {
  if (depth > BOUNDS.depth) fault(`${where} nests deeper than ${BOUNDS.depth}`)
  if (++count.n > BOUNDS.elements) fault(`the card holds more than ${BOUNDS.elements} elements`)
  const held = object(value, `${where} (an element {"type", "props", "children"})`)
  const type = typeof held["type"] === "string" ? held["type"] : fault(`${where}.type must name a component`)
  const component = CATALOG[type] ?? fault(`${where}.type is "${type}": the components are ${COMPONENTS.join(", ")}`)
  for (const key of Object.keys(held)) if (!["type", "props", "children", "visible", "repeat", "on"].includes(key)) fault(`${where} holds "${key}": an element has type, props, children, visible, repeat and on; "${key}" belongs in props if anywhere`)
  const given = "props" in held ? object(held["props"], `${where}.props`) : {}
  const props: Record<string, Json> = {}
  for (const [name, shape] of Object.entries(component.props)) {
    const value = given[name]
    if (value === undefined || value === null) { if (shape.required) fault(`${where}.props.${name} is required for ${type}`); continue }
    props[name] = expression(value, shape.bind === true, `${where}.props.${name}`) ? value : literal(value, shape, name)
  }
  for (const key of Object.keys(given)) if (!(key in component.props)) fault(`${where}.props.${key} is not a prop of ${type}: its props are ${Object.keys(component.props).join(", ") || "none"}`)
  if (type === "chart" && !("values" in props) && !("series" in props)) fault(`${where}.props needs "values" or "series"`)
  if (type === "slider" && typeof props["min"] === "number" && typeof props["max"] === "number" && !(props["max"] > props["min"])) fault(`${where}.props.max must be above min`)
  if (type === "input") secretField(props, given, where)
  const children = "children" in held ? each(held["children"], `${where}.children`, BOUNDS.elements, (member, at) => element(member, `${where}.children[${at}]`, depth + 1, count)) : []
  if (children.length > 0 && !component.children) fault(`${where}: ${type} holds no children`)
  if (type === "tabs" && children.some(child => child.type !== "tab")) fault(`${where}: the children of tabs are tab elements`)
  if ("visible" in held) condition(held["visible"], `${where}.visible`)
  let repeat: Element["repeat"]
  if ("repeat" in held) {
    const held_ = object(held["repeat"], `${where}.repeat`)
    if (!(isObject(held_["statePath"]) && "$item" in held_["statePath"])) pointer(held_["statePath"], `${where}.repeat.statePath`); else relative(held_["statePath"]["$item"], `${where}.repeat.statePath.$item`)
    if (children.length === 0) fault(`${where} repeats but holds no children: the repeated template is a child element`)
    repeat = { statePath: held_["statePath"]!, ...(typeof held_["key"] === "string" ? { key: held_["key"] } : {}) }
  }
  let on: Element["on"]
  if ("on" in held) {
    const held_ = object(held["on"], `${where}.on`)
    const bindings: Record<string, readonly Binding[]> = {}
    for (const [event, value] of Object.entries(held_)) {
      if (!(component.events ?? []).includes(event)) fault(`${where}.on.${event}: ${type} emits ${component.events?.join(", ") || "no events"}`)
      bindings[event] = Array.isArray(value) ? each(value, `${where}.on.${event}`, BOUNDS.entries, (member, at) => binding(member, `${where}.on.${event}[${at}]`)) : [binding(value, `${where}.on.${event}`)]
    }
    on = bindings
  }
  return { type, props, children, ...(held["visible"] === undefined ? {} : { visible: held["visible"] }), ...(repeat === undefined ? {} : { repeat }), ...(on === undefined ? {} : { on }) }
}

/** One card's specification from its JSON value, in its normal form, or the reason it is none, naming what to fix. */
export const readCard = (value: Json): CardSpec => {
  const held = object(value, 'a card, one JSON object {"state", "root"},')
  for (const key of Object.keys(held)) if (key !== "state" && key !== "root") fault(`a card holds "state" and "root", not "${key}"`)
  const state = "state" in held ? object(held["state"], '"state"') : {}
  if (REPORT_PATH.slice(1) in state || REPORTS_PATH.slice(1) in state) fault(`"state" may not seed ${REPORT_PATH} or ${REPORTS_PATH}: the record writes them`)
  if (!("root" in held)) fault('a card needs "root", its element tree')
  const spec = { state, root: element(held["root"]!, "root", 1, { n: 0 }) }
  return spec
}

const FENCE = /^[ \t]*```card[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/gm
type Fence = Readonly<{ from: number; to: number }> & (Readonly<{ spec: CardSpec }> | Readonly<{ fault: string }>)

/** Every card fence of the words, read once: its card, or why it draws none. */
const fences = (text: string): readonly Fence[] => [...text.matchAll(FENCE)].map(hit => {
  const span = { from: hit.index, to: hit.index + hit[0].length }, body = hit[1] ?? ""
  if (body.length > BOUNDS.fence) return { ...span, fault: `the card is ${body.length} characters, over the bound of ${BOUNDS.fence}` }
  try { return { ...span, spec: readCard(parseJson(body) as Json) } } catch (error) { return { ...span, fault: errorMessage(error) } }
})

export type CardSegment = Readonly<{ kind: "words"; text: string }> | Readonly<{ kind: "card"; spec: CardSpec }>

/** The words and the cards of a reply in their order. A fence that does not read stays words, the code it is. */
export const readCards = (text: string): readonly CardSegment[] => {
  const segments: CardSegment[] = []
  let words = "", from = 0
  for (const fence of fences(text)) {
    if (!("spec" in fence)) continue
    words += text.slice(from, fence.from)
    if (words.trim() !== "") segments.push({ kind: "words", text: words.trim() })
    words = ""
    segments.push({ kind: "card", spec: fence.spec })
    from = fence.to
  }
  words += text.slice(from)
  if (words.trim() !== "") segments.push({ kind: "words", text: words.trim() })
  return segments
}

/** What the fences of the words draw, for the door: how many cards read, and the fences that do not, each with its
 * reason, numbered as the person would count the cards. */
export const drawnCards = (text: string): Readonly<{ cards: number; faults: readonly string[] }> => {
  const found = fences(text)
  return { cards: found.filter(fence => "spec" in fence).length, faults: found.flatMap((fence, at) => "fault" in fence ? [`card ${at + 1}: ${fence.fault}`] : []) }
}

const shapeWord = (shape: Shape): string => {
  switch (shape.kind) {
    case "string": case "text": return "text"
    case "number": return shape.min !== undefined && shape.max !== undefined ? `number ${shape.min}–${shape.max}` : "number"
    case "boolean": return "true|false"
    case "enum": return shape.values!.length > 8 ? "name" : shape.values!.join("|")
    case "strings": return "[text]"
    case "numbers": return "[number]"
    case "options": return "[text or {label, value, detail}]"
    case "columns": return "[key or {key, label, align: start|end}]"
    case "rows": return "[{key: value}] or $state"
    case "facts": return "[{label, value}]"
    case "steps": return `[label or {label, detail, state: ${STEP_STATES.join("|")}}]`
    case "checks": return `[{type: ${CHECK_TYPES.join("|")}, message, args: {value}}]`
    case "series": return "[{name, values: [number]}]"
    case "path": return "JSON Pointer"
  }
}

/** The catalogue as the seed spells it, one line per component: rendered from the catalogue so the seed and the
 * reading cannot disagree; the witness holds the seed to this text. */
export const catalogPrompt = (): string => Object.entries(CATALOG).map(([type, component]) => {
  const props = Object.entries(component.props).map(([name, shape]) => `${name}${shape.required ? "*" : ""}${shape.bind ? "~" : ""}: ${shapeWord(shape)}`).join(", ")
  return `- ${type} {${props}}${component.children ? " [children]" : ""}${component.events ? ` [on: ${component.events.join(", ")}]` : ""}: ${component.description}`
}).join("\n")
