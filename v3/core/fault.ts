import type { JsonValue } from "./json.ts"

/**
 * Structured corrective machine output (ARCHITECTURE §3): the code is stable
 * for policy, the detail makes the next LLM pass actionable. A fault never
 * carries a composition secret.
 */
export type Fault = Readonly<{
  code: string
  detail?: JsonValue
}>

export class CoreFault extends Error {
  readonly fault: Fault

  constructor(f: Fault) {
    super(f.detail === undefined ? f.code : `${f.code}: ${JSON.stringify(f.detail)}`)
    this.name = "CoreFault"
    this.fault = f
  }
}

export const fault = (code: string, detail?: JsonValue): CoreFault =>
  new CoreFault(detail === undefined ? { code } : { code, detail })

export const isFault = (error: unknown): error is CoreFault => error instanceof CoreFault

/** Convert any thrown value into a Fault, preserving structured faults exactly. */
export const asFault = (error: unknown, fallbackCode: string): Fault => {
  if (isFault(error)) return error.fault
  const message = error instanceof Error ? error.message : String(error)
  return { code: fallbackCode, detail: message }
}
