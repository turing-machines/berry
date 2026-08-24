import type { Hash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Registers } from "./registers.ts"
import { landingOf, commit } from "./registers.ts"
import type { Context } from "./compile.ts"
import { compile } from "./compile.ts"
import type { Completion } from "../tape/block.ts"
import { callsOf } from "../tape/block.ts"
import type { Model } from "../model/model.ts"
import type { ToolDefinition } from "./tools.ts"
import { permittedOf } from "./tools.ts"
import type { Parsed } from "./parse.ts"
import { parse } from "./parse.ts"
import { recordOf, trapOutputOf } from "./record.ts"
import { ProcessorException, trapRecord } from "./exceptions.ts"
import type { Limits } from "./limits.ts"
import type { Policy } from "./policy.ts"

/**
 * THE STEP (P§6) — the derived machine, one turn of the crank, phases in
 * the order the data forces (PC T2): compile (reads only cl(R)) → infer
 * (the one oracle call) → parse → record + append → commit (the head
 * write). Live sets {h,k} → {h,o,k} → {h′,k}: nothing of the output
 * survives the step outside the record. The step never serves a call —
 * dispatch is the loop's (and the monitor's) — it records what the
 * executor asked for.
 */
export type Deps = Readonly<{ tape: Tape; model: Model; tools: readonly ToolDefinition[]; limits: Limits; policy: Policy }>

export type StepResult = Readonly<{
  registers: Registers
  record: Hash
  context: Context
  /** the parsed output, or the exception that made the step a trap */
  parsed: Parsed | ProcessorException
}>

const complete = async (deps: Deps, context: Context, signal: AbortSignal | undefined): Promise<Completion> => {
  let failure: unknown
  for (let attempt = 0; attempt <= deps.policy.exceptions.inferRetries; attempt += 1) {
    if (signal?.aborted) throw new ProcessorException("watchdog", "the run was cut before the oracle answered") // the operator's counter expired: no retry
    try {
      return await deps.model.complete(context, signal)
    } catch (error) {
      failure = error
    }
  }
  throw new ProcessorException("infer_failed", `the oracle did not answer: ${failure instanceof Error ? failure.message : String(failure)}`)
}

/** A head that is a terminal record — an output with stop "halt" and no
 * calls, under no frame — does not step again (T19, I16): the terminal
 * record is the run's end; a budget cut (watchdog) is not terminal. */
const isTerminal = (deps: Deps, registers: Registers): boolean => {
  const head = deps.tape.read(registers.head)
  // a frame whose whole ancestry is tail-marked lands nowhere: its halt is terminal too (exec — registers.ts landingOf)
  return head?.body.kind === "output" && head.body.completion.stop === "halt" && callsOf(head.body.completion).length === 0 && landingOf(deps.tape.read, registers.frame) === undefined
}

export const step = async (deps: Deps, registers: Registers, signal?: AbortSignal): Promise<StepResult> => {
  if (isTerminal(deps, registers)) throw new ProcessorException("halted", `${registers.head} is a terminal record — the run has ended`)
  const tools = permittedOf(deps.tape.read, registers) // the step's permissions (D17): the declarations the tag names, the frame narrows
  const context = compile(deps.tape, registers, tools, deps.limits) // fetch
  const completion = await complete(deps, context, signal) // execute — exactly one accepted sample
  let parsed: Parsed | ProcessorException
  try {
    parsed = parse(completion, tools, context.addresses, context.shown) // decode
  } catch (error) {
    if (!(error instanceof ProcessorException)) throw error
    parsed = error
  }
  if (parsed instanceof ProcessorException) {
    // the output stands in the log as the trap it is; the trap-record names the class (D9)
    const raw = deps.tape.append(trapOutputOf(completion, registers))
    const trap = deps.tape.append(trapRecord(raw, registers, parsed.code, parsed.message))
    return { registers: commit(registers, trap), record: raw, context, parsed }
  }
  const record = deps.tape.append(recordOf(parsed, registers)) // append
  return { registers: commit(registers, record), record, context, parsed } // commit
}
