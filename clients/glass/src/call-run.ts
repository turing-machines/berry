import { isObject, type JsonValue, type MapEntryView } from "../../../server/wire.ts"

/** The call's run spec: one ordinary map name holding a stored
 * `POST /run` body — the door's own RunInput vocabulary (§19.5), not a
 * glass format. A run MODULE is a folder convention: the spec stands
 * at `run/<name>/spec`, its content (the standing declaration the
 * spec's `system` entry names) beside it under the same namespace.
 * The Machine does not know this key; a seed may omit it and the call
 * affordance simply does not exist. */
export const CALL_RUN_KEY = "run/call/spec"

export type BirthEntry = string | Readonly<{ key: string; value: JsonValue }>

/** The birth fields the spec carries — RunInput minus `head` (the
 * line's home is the head the user dialed from). THE BIRTH IS A MAP
 * (§13.3): `map` is the line's whole address space; the dialing glass
 * appends the live `model/config` itself (docs/LIVE.md — the dial's
 * choice), replacing any spec-carried one. */
export type CallRun = Readonly<{
  input: string
  wait?: boolean
  name?: string
  map?: readonly BirthEntry[]
}>

const birthEntry = (held: JsonValue): held is BirthEntry =>
  typeof held === "string" || (isObject(held) && typeof held["key"] === "string" && held["value"] !== undefined)

/** The entry's key whatever its spelling — the bare string IS its key. */
export const birthKeyOf = (held: BirthEntry): string => (typeof held === "string" ? held : held.key)

export const callRunOf = (entries: readonly MapEntryView[]): CallRun | undefined => {
  const stored = entries.find((entry) => entry.key === CALL_RUN_KEY)?.value
  if (!isObject(stored) || typeof stored["input"] !== "string") return undefined
  const wait = stored["wait"]
  const name = stored["name"]
  if (wait !== undefined && typeof wait !== "boolean") return undefined
  if (name !== undefined && typeof name !== "string") return undefined
  const map = stored["map"]
  if (map !== undefined && !(Array.isArray(map) && map.every(birthEntry))) return undefined
  return {
    input: stored["input"],
    ...(wait === undefined ? {} : { wait }),
    ...(name === undefined ? {} : { name }),
    ...(map === undefined ? {} : { map: map as readonly BirthEntry[] }),
  }
}
