import type { CompilePolicy } from "./compile.ts"
import type { ExceptionPolicy } from "./exceptions.ts"

/**
 * THE ONE PLACE OF DECISIONS (P§10, §13.5): everything the research marked
 * chosen is a parameter of a fixed mechanism, and the values chosen for
 * Berry live here and nowhere else (policy/mechanism separation — Hydra).
 * The types live with their mechanisms; no mechanism imports this file —
 * the composition (processor.ts) hands the values in.
 *
 * D2  block limits — limits.ts (constants)
 * D3/D6 handles — prefix table (handles.ts), names are atoms to the executor
 * D4  replay from the record only; no seeds
 * D5  window: base cursor + handles (links); oldest-first collapse; the
 *     suffix window is forbidden (T11)
 * D8  one record per step; parents[0] = the previous head; tag mandatory
 * D9  unrecognized output → stop: "trap" + trap-record; the oracle asked
 *     twice more before infer_failed
 * D10 frames = call records (no second node); `frame` register = a link
 * D11 the nonce source is the world's — the monitor's spawn takes it; a closed call needs none
 * D13 one writer per head
 * D14 HALT = the terminal record (stop: "halt" with no calls under HALT)
 * D16 own reads trusted (the tape verifies anyway); imports verified at the port
 * D17 the step's tool definitions are its permissions; a call outside them is a trap
 */
export type Policy = Readonly<{ compile: CompilePolicy; exceptions: ExceptionPolicy }>

export const POLICY: Policy = {
  compile: { truncation: "collapse-oldest" },
  exceptions: { unrecognized: "trap-record", inferRetries: 2 },
}
