import type { Json } from "./json.ts"
import { record } from "./objects.ts"
import { CONDITION_OPERATORS, REPORT_PATH, REPORTS_PATH, type Binding, type Element } from "./cards.ts"

/** The algebra a card runs by: JSON Pointers into its state, expressions resolved over a snapshot of that state
 * and the current repeat scope, visibility, and the fold of the record into the state. Pure: the same functions
 * serve Glass, the tests and any reading of a card's answers. The semantics follow json-render's (resolution
 * order, one operator per condition, numeric operators false unless both sides are numbers, `not` inverting the
 * whole), so a model's prior holds; the fold is Berry's: a report's marks and the report itself are the only
 * writes the record makes into a card's draft. */

type Fields = Readonly<{ [key: string]: Json }>
const isObject = (value: unknown): value is Fields => record(value) !== undefined
export type State = Fields
/** Inside a repeat: the current item, its index, and the absolute path of the item in the state. */
export type Scope = Readonly<{ item: Json; index: number; basePath: string }> | undefined

const unescape = (token: string): string => token.replaceAll("~1", "/").replaceAll("~0", "~")
export const tokens = (path: string): readonly string[] => path === "" ? [] : path.slice(1).split("/").map(unescape)

export const getPath = (state: Json, path: string): Json | undefined => {
  let at: Json | undefined = state
  for (const token of tokens(path)) {
    if (Array.isArray(at)) at = at[Number(token)]
    else if (isObject(at)) at = at[token]
    else return undefined
    if (at === undefined) return undefined
  }
  return at
}

/** The state with a value set at a path, every container on the way copied, absent containers made: an object for
 * a named token, an array for a numeric one. */
export const setPath = (state: State, path: string, value: Json): State => {
  const parts = tokens(path)
  if (parts.length === 0) return isObject(value) ? value : state
  const write = (held: Json | undefined, at: number): Json => {
    const token = parts[at]!
    if (at === parts.length - 1) {
      if (Array.isArray(held)) { const copy = [...held]; copy[Number(token)] = value; return copy }
      return { ...(isObject(held) ? held : {}), [token]: value }
    }
    const next = Array.isArray(held) ? held[Number(token)] : isObject(held) ? held[token] : undefined
    const inner = write(next ?? (/^\d+$/.test(parts[at + 1]!) ? [] : {}), at + 1)
    if (Array.isArray(held)) { const copy = [...held]; copy[Number(token)] = inner; return copy }
    return { ...(isObject(held) ? held : {}), [token]: inner }
  }
  return write(state, 0) as State
}

export const removeAt = (state: State, path: string, index: number): State => {
  const held = getPath(state, path)
  return Array.isArray(held) ? setPath(state, path, held.filter((_, at) => at !== index)) : state
}

/** An item-relative path made absolute in the scope: "" is the item itself. */
export const itemPath = (scope: Scope, field: string): string | undefined => scope === undefined ? undefined : field === "" ? scope.basePath : `${scope.basePath}/${field}`

const compare = (subject: Json | undefined, held: Fields): boolean => {
  const operator = CONDITION_OPERATORS.find(key => key in held)
  let result: boolean
  if (operator === undefined) result = subject !== undefined && subject !== null && subject !== false && subject !== 0 && subject !== ""
  else if (operator === "eq") result = subject === held["eq"]
  else if (operator === "neq") result = subject !== held["neq"]
  else {
    const other = held[operator]
    result = typeof subject === "number" && typeof other === "number" && (operator === "gt" ? subject > other : operator === "gte" ? subject >= other : operator === "lt" ? subject < other : subject <= other)
  }
  return held["not"] === true ? !result : result
}

/** Whether a condition holds over the state in the scope. */
export const holds = (condition: Json | undefined, state: State, scope: Scope): boolean => {
  if (condition === undefined) return true
  if (typeof condition === "boolean") return condition
  if (Array.isArray(condition)) return condition.every(member => holds(member as Json, state, scope))
  if (!isObject(condition)) return false
  if (Array.isArray(condition["$and"])) return condition["$and"].every(member => holds(member as Json, state, scope))
  if (Array.isArray(condition["$or"])) return condition["$or"].some(member => holds(member as Json, state, scope))
  const subject = typeof condition["$state"] === "string" ? getPath(state, condition["$state"])
    : typeof condition["$item"] === "string" ? (condition["$item"] === "" ? scope?.item : scope === undefined ? undefined : getPath(scope.item, `/${condition["$item"]}`))
    : condition["$index"] === true ? scope?.index : undefined
  return compare(subject, condition)
}

const TEMPLATE = /\$\{([^}]*)\}/g
const asText = (value: Json | undefined): string => value === undefined || value === null ? "" : typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value)

/** A prop's value with every expression in it resolved over the state and the scope: `$state` and `$item` read,
 * `$bindState`/`$bindItem` read the bound path, `$index` is the index, `$cond` picks, `$template` interpolates
 * `${/path}` from the state and `${field}` from the item; plain arrays and objects resolve inside. */
export const resolve = (value: Json, state: State, scope: Scope): Json => {
  if (Array.isArray(value)) return value.map(member => resolve(member as Json, state, scope))
  if (!isObject(value)) return value
  if (typeof value["$state"] === "string") return getPath(state, value["$state"]) ?? null
  if (typeof value["$bindState"] === "string") return getPath(state, value["$bindState"]) ?? null
  if (typeof value["$item"] === "string") return (value["$item"] === "" ? scope?.item : scope === undefined ? undefined : getPath(scope.item, `/${value["$item"]}`)) ?? null
  if (typeof value["$bindItem"] === "string") return (scope === undefined ? undefined : getPath(scope.item, `/${value["$bindItem"]}`)) ?? null
  if (value["$index"] === true) return scope?.index ?? null
  if ("$cond" in value) return holds(value["$cond"], state, scope) ? resolve(value["$then"] ?? null, state, scope) : resolve(value["$else"] ?? null, state, scope)
  if (typeof value["$template"] === "string") return value["$template"].replace(TEMPLATE, (_, key: string) => asText(key.startsWith("/") ? getPath(state, key) : scope === undefined ? getPath(state, `/${key}`) : getPath(scope.item, `/${key}`) ?? getPath(state, `/${key}`)))
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, resolve(member, state, scope)]))
}

/** The props a component writes back: prop name to the absolute state path it is bound to. */
export const bindingsOf = (props: Fields, scope: Scope): Readonly<Record<string, string>> => Object.fromEntries(Object.entries(props).flatMap(([name, value]) => {
  if (!isObject(value)) return []
  if (typeof value["$bindState"] === "string") return [[name, value["$bindState"]]]
  if (typeof value["$bindItem"] === "string") { const path = itemPath(scope, value["$bindItem"]); return path === undefined ? [] : [[name, path]] }
  return []
}))

/** A state path given literally or as `{"$item": field}`, made absolute in the scope. */
export const statePathOf = (value: Json | undefined, scope: Scope): string | undefined =>
  typeof value === "string" ? value : isObject(value) && typeof value["$item"] === "string" ? itemPath(scope, value["$item"]) : undefined

/** The array an element repeats over, and the absolute path of it, in the scope. */
export const repeated = (statePath: Json, state: State, scope: Scope): Readonly<{ path: string; items: readonly Json[] }> | undefined => {
  const path = statePathOf(statePath, scope)
  if (path === undefined) return undefined
  const items = getPath(state, path)
  return Array.isArray(items) ? { path, items } : undefined
}

/** A mark a report made: a concrete path and the value written there. */
export type Mark = Readonly<{ statePath: string; value: Json }>
/** A report as the record holds it: the event the machine read, and the marks the card made with it. */
export type Report = Readonly<{ event: Json; set?: readonly Mark[] }>

/** A report's marks resolved in the state and the scope at the moment it fires, so the record holds concrete paths
 * and values and replays them without the scope. */
export const marksOf = (binding: Binding, state: State, scope: Scope): readonly Mark[] =>
  Array.isArray(binding.params["set"]) ? binding.params["set"].flatMap(member => {
    if (!isObject(member)) return []
    const statePath = statePathOf(member["statePath"], scope)
    return statePath === undefined ? [] : [{ statePath, value: resolve(member["value"] ?? null, state, scope) }]
  }) : []

/** The state after one report of the record: its marks applied, the report at /report, and appended to /reports. */
export const applyReport = (state: State, report: Report): State => {
  let next = state
  for (const mark of report.set ?? []) next = setPath(next, mark.statePath, mark.value)
  const reports = getPath(next, REPORTS_PATH)
  return setPath(setPath(next, REPORTS_PATH, [...(Array.isArray(reports) ? reports : []), report.event]), REPORT_PATH, report.event)
}

/** The card's state as the record leaves it: the seed, then every recorded report in order. */
export const foldState = (seed: State, reports: readonly Report[]): State => reports.reduce(applyReport, seed)

/** A local action's effect on the state; a report is not a local action and leaves the state to `applyReport`. */
export const applyAction = (state: State, binding: Binding, scope: Scope): State => {
  const path = statePathOf(binding.params["statePath"], scope)
  if (path === undefined) return state
  switch (binding.action) {
    case "setState": return setPath(state, path, resolve(binding.params["value"] ?? null, state, scope))
    case "pushState": {
      const held = getPath(state, path)
      let next = setPath(state, path, [...(Array.isArray(held) ? held : []), resolve(binding.params["value"] ?? null, state, scope)])
      const clear = binding.params["clearStatePath"]
      if (typeof clear === "string") next = setPath(next, clear, "")
      return next
    }
    case "removeState": { const index = resolve(binding.params["index"] ?? null, state, scope); return typeof index === "number" ? removeAt(state, path, index) : state }
    case "report": return state
  }
}

/** Whether an element shows in the state and the scope. */
export const shown = (element: Element, state: State, scope: Scope): boolean => holds(element.visible, state, scope)
