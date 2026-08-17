import { isObject, type StoreEntryView } from "../../../server/wire.ts"

/** The call's run spec: one ordinary Store slot holding a stored
 * `POST /run` body — the door's own RunInput vocabulary (§19.5), not a
 * glass format. A run MODULE is a folder convention: the spec stands
 * at `run/<name>/spec`, its content (the standing prompt the spec's
 * `value` names) beside it under the same namespace. The Machine does
 * not know this key; a seed may omit it and the call affordance
 * simply does not exist. */
export const CALL_RUN_KEY = "run/call/spec"

/** The birth fields the spec carries — RunInput minus the two the
 * dialing glass itself owns: `head` (the line's home is the head the
 * user dialed from) and `config` (the live model is the call dial's
 * choice, docs/LIVE.md — a spec-carried config would silently fight
 * the dial and is ignored). */
export type CallRun = Readonly<{
  input: string
  wait?: boolean
  name?: string
  /** §13.3: the child's standing band, in order — the run door's own
   * vocabulary; absent means a bare band of the prompt alone. */
  context?: readonly string[]
  /** §14.3: the child's table dials — `tools/<name>` booleans hide one
   * instruction, `table/held` names the EXACT set the line holds (a
   * voice head with the full table once carried 22 declarations into
   * a weak live model's prompt). */
  store?: readonly Readonly<{ key: string; value: boolean | readonly string[] }>[]
}>

export const callRunOf = (entries: readonly StoreEntryView[]): CallRun | undefined => {
  const stored = entries.find((entry) => entry.key === CALL_RUN_KEY)?.value
  if (!isObject(stored) || typeof stored["input"] !== "string") return undefined
  const wait = stored["wait"]
  const name = stored["name"]
  if (wait !== undefined && typeof wait !== "boolean") return undefined
  if (name !== undefined && typeof name !== "string") return undefined
  const declared = stored["context"]
  if (declared !== undefined && !(Array.isArray(declared) && declared.every((one) => typeof one === "string"))) return undefined
  const dials = stored["store"]
  const dialValue = (v: unknown): boolean => typeof v === "boolean" || (Array.isArray(v) && v.every((s) => typeof s === "string"))
  if (dials !== undefined && !(Array.isArray(dials) && dials.every((d) => isObject(d) && typeof d["key"] === "string" && dialValue(d["value"])))) return undefined
  return {
    input: stored["input"],
    ...(wait === undefined ? {} : { wait }),
    ...(name === undefined ? {} : { name }),
    ...(declared === undefined ? {} : { context: declared as readonly string[] }),
    ...(dials === undefined ? {} : { store: dials as readonly { key: string; value: boolean | readonly string[] }[] }),
  }
}
