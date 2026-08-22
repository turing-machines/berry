import type { Hash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Content } from "../tape/block.ts"
import { callsOf, draftOf } from "../tape/block.ts"
import type { RefStore } from "./ref.ts"
import type { Registers } from "./registers.ts"
import { registersOf, snapshot } from "./registers.ts"
import type { Model } from "../model/model.ts"
import type { ToolDefinition, Walk } from "./tools.ts"
import { CALL, permittedOf } from "./tools.ts"
import type { Limits } from "./limits.ts"
import { LIMITS } from "./limits.ts"
import type { Policy } from "./policy.ts"
import { POLICY } from "./policy.ts"
import type { Deps, StepResult } from "./step.ts"
import { step } from "./step.ts"
import type { RunOptions } from "./loop.ts"
import { INSTRUCTIONS, run } from "./loop.ts"
import type { Replayed } from "./replay.ts"
import { replay } from "./replay.ts"
import type { Context } from "./compile.ts"
import { compile } from "./compile.ts"

/**
 * THE PROCESSOR — the composition (P§14): the tape, the register file, the
 * durable root, the model, the step's tool definitions (its permissions —
 * the processor's own four words first, then the world's), the limits and
 * the policy, assembled once. The composites of P§5 are
 * one-liners over the core: snapshot is the head's name, restore reads
 * it, genesis is one data block that is its own base and tag.
 */
export type ProcessorDeps = Readonly<{
  tape: Tape
  ref: RefStore
  model: Model
  /** the world's tools — the processor's own instructions are always declared */
  tools: readonly ToolDefinition[]
  /** the world's path reader for `load { path }`; without it a path is refused */
  walk?: Walk
  limits?: Limits
  policy?: Policy
}>

export type Processor = Readonly<{
  /** the first block of a computation — the closure it starts from: its system text and the names it is born
   * holding (block parts, parents by the closure law; the window renders them as handles); it is its own base and tag */
  genesis(content: Content): Registers
  step(registers: Registers): Promise<StepResult>
  run(registers: Registers, options: RunOptions): Promise<Registers>
  replay(head: Hash): readonly Replayed[]
  compile(registers: Registers): Context
  snapshot(registers: Registers): Hash
  restore(head: Hash): Registers
  /** the durable root: the head that survives a restart */
  ref: RefStore
  deps: Deps
}>

export const createProcessor = (given: ProcessorDeps): Processor => {
  const deps: Deps = {
    tape: given.tape,
    model: given.model,
    tools: [...INSTRUCTIONS, ...given.tools],
    limits: given.limits ?? LIMITS,
    policy: given.policy ?? POLICY,
    ...(given.walk === undefined ? {} : { walk: given.walk }),
  }
  const processor: Processor = {
    genesis: (content) => {
      const head = deps.tape.append(draftOf({ kind: "data", content }, "processor"))
      return { head, base: head, tag: head, frame: undefined }
    },
    step: (registers) => step(deps, registers),
    run: async (registers, options) => {
      const end = await run(deps, registers, options)
      given.ref.write(end.head)
      return end
    },
    replay: (head) => replay(deps.tape, head, deps.tools, deps.limits),
    compile: (registers) => compile(deps.tape, registers, permittedOf(deps.tape.read, deps.tools, registers), deps.limits),
    snapshot,
    restore: (head) => {
      const registers = registersOf(deps.tape.read, head)
      // a closed call's record standing as the head is a child about to run: the record is its head, base and frame
      // (the loop enters the child the moment the call is recorded; a power-off in between restores the same)
      const block = deps.tape.read(head)
      const call = block?.body.kind === "output" ? callsOf(block.body.completion) : []
      return call.length === 1 && call[0]?.tool === CALL ? { head, base: head, tag: registers.tag, frame: head } : registers
    },
    ref: given.ref,
    deps,
  }
  return processor
}
