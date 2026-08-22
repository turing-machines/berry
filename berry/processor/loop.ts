import type { Hash } from "../tape/hash.ts"
import type { Call } from "../tape/block.ts"
import { resultOf, watchdogOf } from "../tape/block.ts"
import type { Registers } from "./registers.ts"
import { commit, registersOf } from "./registers.ts"
import type { Deps } from "./step.ts"
import { step } from "./step.ts"
import { ProcessorException, trapRecord } from "./exceptions.ts"
import { isHandle } from "./handles.ts"
import type { Context } from "./compile.ts"
import type { Serve } from "./tools.ts"

/**
 * THE LOOP (P§6): run = unfold step. Dispatch after each step: calls are
 * served in issue order (the bundle law) and each answer is a result record
 * paired to the step's record; the built-in instructions of the processor
 * — load, set_base, call — are served here; every other tool is the
 * world's or the monitor's, served through `serve`. A step with no calls
 * halts: under HALT the run stops (the terminal record, D14); under a
 * frame it RETURNS — the closed call is the processor's mechanism (PC T5):
 * the call record is the frame, the child runs from it as head and base
 * under the caller's own tag (a subroutine, not a process — CALL keeps
 * the ASID; the frame tells its records apart), and the child's end_turn
 * writes the resume record on the caller's
 * chain (the value rides as a link) and restores the caller's registers
 * from the frame. A budget of steps is the watchdog (stop: "watchdog").
 */
export type RunOptions = Readonly<{ serve: Serve; budget: number }>

export const LOAD = "load"
export const SET_BASE = "set_base"
export const CALL = "call"

const handleArg = (call: Call, key: string, handles: Context["handles"]): Hash => {
  const args = call.args as { readonly [key: string]: unknown }
  const value = args[key]
  if (!isHandle(value)) throw new ProcessorException("parse_failure", `${call.tool}: ${key} must be a handle`)
  const hash = handles.get(value)
  if (hash === undefined) throw new ProcessorException("invisible_reference", `${value} names nothing in the window`)
  return hash
}

export const run = async (deps: Deps, start: Registers, options: RunOptions): Promise<Registers> => {
  let registers = start
  for (let taken = 0; taken < options.budget; taken += 1) {
    const result = await step(deps, registers)
    registers = result.registers
    if (result.parsed instanceof ProcessorException) continue // the trap-record is the head; the executor sees it next
    const { calls } = result.parsed
    if (calls.length === 0) {
      if (registers.frame === undefined) return registers // HALT — the terminal record stands (D14)
      // RETURN — end_turn under a frame: the resume record on the caller's chain, the caller's registers from the frame
      const caller = registersOf(deps.tape.read, registers.frame)
      const resume = deps.tape.append(resultOf(registers.frame, caller.tag, [{ kind: "block", block: registers.head }]))
      registers = { head: resume, base: caller.base, tag: caller.tag, frame: caller.frame }
      continue
    }
    for (const [at, call] of calls.entries()) {
      const slot = at === 0 ? undefined : { at, lead: registers.head }
      try {
        if (call.tool === CALL) {
          if (calls.length !== 1) throw new ProcessorException("parse_failure", "a closed call stands alone in its step")
          // the child: the call record is its head, base and frame; the TAG stays the caller's —
          // a closed call is a subroutine of the same computation (CALL keeps the ASID; the frame
          // tells the callee's records apart), never a new process
          registers = { head: result.record, base: result.record, tag: registers.tag, frame: result.record }
          break
        }
        if (call.tool === SET_BASE) {
          const target = handleArg(call, "handle", result.context.handles)
          const answer = deps.tape.append(resultOf(result.record, registers.tag, [{ kind: "text", text: "base set" }, { kind: "block", block: target }], slot))
          registers = { ...commit(registers, answer), base: target }
          continue
        }
        if (call.tool === LOAD) {
          const target = handleArg(call, "handle", result.context.handles)
          if (deps.tape.read(target) === undefined && !deps.tape.has(target)) throw new ProcessorException("invisible_reference", `${target} does not stand`)
          registers = commit(registers, deps.tape.append(resultOf(result.record, registers.tag, [{ kind: "block", block: target }], slot)))
          continue
        }
        const content = await options.serve(call, registers, result.context)
        registers = commit(registers, deps.tape.append(resultOf(result.record, registers.tag, content, slot)))
      } catch (error) {
        if (!(error instanceof ProcessorException)) throw error
        registers = commit(registers, deps.tape.append(trapRecord(result.record, registers, error.code, error.message, slot)))
      }
    }
  }
  // the budget expired: the watchdog's record, standing on the tip it ends
  return commit(registers, deps.tape.append(watchdogOf([{ kind: "text", text: `the budget of ${options.budget} steps expired` }], "processor", registers, registers.head)))
}
