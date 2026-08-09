import type { JsonValue } from "./json.ts"

/**
 * Boundary faults are corrective machine output (§14.10): a stable `code`
 * for policy, a `detail` naming the invalid path, the expected shape and —
 * when safe — the observed shape, so the next pass can act. A fault never
 * includes a composition secret.
 */
export type Fault = Readonly<{
  code: string
  detail?: JsonValue
}>

/** The thrown carrier of one Fault record. */
export class FaultError extends Error {
  readonly fault: Fault

  constructor(f: Fault) {
    super(f.detail === undefined ? f.code : `${f.code}: ${JSON.stringify(f.detail)}`)
    this.name = "FaultError"
    this.fault = f
  }
}

export const fault = (code: string, detail?: JsonValue): FaultError =>
  new FaultError(detail === undefined ? { code } : { code, detail })

export const isFault = (error: unknown): error is FaultError => error instanceof FaultError

/** Convert any thrown value into a Fault, preserving structured faults exactly. */
export const asFault = (error: unknown, fallbackCode: string): Fault => {
  if (isFault(error)) return error.fault
  const message = error instanceof Error ? error.message : String(error)
  return { code: fallbackCode, detail: message }
}
