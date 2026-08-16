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
}>

export const callProgramOf = (entries: readonly StoreEntryView[]): CallProgram | undefined => {
  const stored = entries.find((entry) => entry.key === GLASS_CALL_PROGRAM_KEY)?.value
  if (!isObject(stored) || typeof stored["value"] !== "string" || typeof stored["input"] !== "string") return undefined
  const daemon = stored["daemon"]
  const name = stored["name"]
  if (daemon !== undefined && typeof daemon !== "boolean") return undefined
  if (name !== undefined && typeof name !== "string") return undefined
  return {
    value: stored["value"],
    input: stored["input"],
    ...(daemon === undefined ? {} : { daemon }),
    ...(name === undefined ? {} : { name }),
  }
}
