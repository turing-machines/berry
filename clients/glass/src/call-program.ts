import { isObject, type StoreEntryView } from "../../../server/wire.ts"

/** The glass application's one ordinary Store slot. The Machine does
 * not know this key or this shape; a different image may omit it and
 * the call affordance simply does not exist. */
export const GLASS_CALL_PROGRAM_KEY = "applications/glass/call"

export type CallProgram = Readonly<{
  value: string
  input: string
  daemon?: boolean
  name?: string
  /** §14.3: the child's table dials — `tools/<name>` booleans hide one
   * instruction, `table/held` names the EXACT set the line holds (a
   * voice head with the full table once carried 22 declarations into
   * a weak live model's prompt). */
  store?: readonly Readonly<{ key: string; value: boolean | readonly string[] }>[]
}>

export const callProgramOf = (entries: readonly StoreEntryView[]): CallProgram | undefined => {
  const stored = entries.find((entry) => entry.key === GLASS_CALL_PROGRAM_KEY)?.value
  if (!isObject(stored) || typeof stored["value"] !== "string" || typeof stored["input"] !== "string") return undefined
  const daemon = stored["daemon"]
  const name = stored["name"]
  if (daemon !== undefined && typeof daemon !== "boolean") return undefined
  if (name !== undefined && typeof name !== "string") return undefined
  const dials = stored["store"]
  const dialValue = (v: unknown): boolean => typeof v === "boolean" || (Array.isArray(v) && v.every((s) => typeof s === "string"))
  if (dials !== undefined && !(Array.isArray(dials) && dials.every((d) => isObject(d) && typeof d["key"] === "string" && dialValue(d["value"])))) return undefined
  return {
    value: stored["value"],
    input: stored["input"],
    ...(daemon === undefined ? {} : { daemon }),
    ...(name === undefined ? {} : { name }),
    ...(dials === undefined ? {} : { store: dials as readonly { key: string; value: boolean | readonly string[] }[] }),
  }
}
