import type { Hash } from "../tape/hash.ts"
import type { Draft } from "../tape/block.ts"
import { resultOf } from "../tape/block.ts"
import type { Registers } from "./registers.ts"

/**
 * THE EXCEPTIONS OF THE STEP (P§6.1) — a processor entity: the processor
 * raises them, the monitor handles them (CPU canon: the trap is raised by
 * the hardware, served by the OS). The list is total — every outcome of a
 * step has a class — and the classes the model is shown are delivered as a
 * trap-record: a result record paired to the output that raised it, whose
 * content leads with { error: code } — the wire's tool_result{is_error} is
 * compile's projection of it. What the model never sees (name_clash,
 * parents_missing, head_conflict, halted, stuck, context_overflow) is a
 * named outcome thrown upward.
 */
export type ExceptionCode =
  | "context_overflow" // the irreducible window core (system + tools + head) exceeds W — no step
  | "block_too_large" // one block does not fit W; read as a zipper (collapsed)
  | "output_overflow" // the output was cut at W′ (stop_reason max_tokens)
  | "parse_failure" // the output is not in the grammar (malformed call, args off schema)
  | "unknown_tool" // a call to a tool outside the step's definitions — never executed
  | "permission_denied" // same law, the name the monitor reads when the list was narrowed
  | "invisible_reference" // a handle outside the visible set (Garbage)
  | "name_clash" // the tape's collision witness
  | "parents_missing" // M3 violated by a program error — unrepresentable for own records
  | "head_conflict" // the head write lost a CAS (≥ 2 writers only)
  | "halted" // a step requested on a head with a terminal record
  | "infer_failed" // the oracle did not answer (adapter)
  | "stuck" // no handler accepted the outcome
  | "watchdog" // an external budget expired

export class ProcessorException extends Error {
  readonly code: ExceptionCode
  constructor(code: ExceptionCode, message: string) {
    super(`${code}: ${message}`)
    this.code = code
  }
}

/** The trap-record: the step's exception as a record paired to the
 * output that raised it (D9 default) — in the tape's grammar a result,
 * in the wire's a tool_result{is_error}. One composer. */
export const trapRecord = (call: Hash, registers: Registers, code: ExceptionCode, message: string, slot?: Readonly<{ at: number; lead: Hash }>): Draft =>
  resultOf(call, registers.tag, [{ kind: "json", value: { error: code } }, { kind: "text", text: message }], slot)

/** D9: what the step does with an unrecognized output — record it as a
 * trap (stop: "trap") and deliver the trap-record, or stop; and how often
 * an unanswering oracle is asked again before the step gives up. */
export type ExceptionPolicy = Readonly<{ unrecognized: "trap-record" | "stuck"; inferRetries: number }>
