import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"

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

/** Strict reader of a stored Fault envelope: `{ code }` or `{ code, detail }`. */
export const decodeFault = (value: JsonValue): Fault => {
  if (isJsonObject(value)) {
    const keys = Object.keys(value).sort()
    const code = value["code"]
    if (typeof code === "string" && code.length > 0) {
      if (keys.length === 1 && keys[0] === "code") return { code }
      if (keys.length === 2 && keys[0] === "code" && keys[1] === "detail" && value["detail"] !== undefined) {
        return { code, detail: value["detail"] as JsonValue }
      }
    }
  }
  throw fault("fault_invalid", { expected: "{ code, detail? }", observed: typeof value })
}

/** Convert any thrown value into a Fault, preserving structured faults exactly. */
export const asFault = (error: unknown, fallbackCode: string): Fault => {
  if (isFault(error)) return error.fault
  const message = error instanceof Error ? error.message : String(error)
  return { code: fallbackCode, detail: message }
}

/** A Fault AS the JSON it already is — the ONE crossing from the fault
 * record to a JsonValue seam (a wire body, a payload field). Every
 * Fault is JSON by construction (§14.10: a code plus optional JSON
 * detail); TypeScript alone cannot carry the named shape into an
 * index signature, and before this function sixty-odd double-casts
 * (`as unknown as JsonValue`) restated that fact at every seam. */
export const jsonOf = (failure: Fault): JsonValue => (failure.detail === undefined ? { code: failure.code } : { code: failure.code, detail: failure.detail })
