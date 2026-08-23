import type { Hash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Content } from "../tape/block.ts"
import { isJsonRecord } from "../tape/hash.ts"
import { callsOf, draftOf } from "../tape/block.ts"
import type { RefStore } from "./ref.ts"
import type { Registers } from "./registers.ts"
import { registersOf, snapshot } from "./registers.ts"
import type { Model } from "../model/model.ts"
import type { ToolDefinition } from "./tools.ts"
import { CALL, DECLARATIONS, declarationsOf, frameCallOf, permittedOf } from "./tools.ts"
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
 * durable root, the model, the words the step may call (its permissions —
 * the processor's own four first, then the world's devices), the limits
 * and the policy, assembled once. THE DECLARATIONS ARE DATA OF THE LOG: the
 * list is written as a record of the world when the processor is composed
 * (tools.ts declarationsOf — identical lists collapse) and the genesis
 * names it under the role `tools`; the step reads its permissions off the
 * tag, never off the composition (toolsOf), so replay is a function of the
 * tape alone. The composites of P§5 are one-liners over the core: snapshot
 * is the head's name, restore reads it, genesis is one data block that is
 * its own base and tag.
 */
export type ProcessorDeps = Readonly<{
  tape: Tape
  ref: RefStore
  model: Model
  /** the world's tools — the processor's own instructions are always declared */
  tools: readonly ToolDefinition[]
  limits?: Limits
  policy?: Policy
}>

export type Processor = Readonly<{
  /** the first block of a computation — the closure it starts from: its system text and the names it is born
   * holding — the roles a json part says (`image`, `previous` from the port; `tools`, the declarations, added here) and the
   * same names as block parts (parents by the closure law; the window renders them as addresses); it is its own base and tag */
  genesis(content: Content): Registers
  step(registers: Registers): Promise<StepResult>
  run(registers: Registers, options: RunOptions): Promise<Registers>
  replay(head: Hash): readonly Replayed[]
  compile(registers: Registers): Context
  snapshot(registers: Registers): Hash
  restore(head: Hash): Registers
  /** the durable root: the head that survives a restart */
  ref: RefStore
  /** the declarations record — the words this composition serves, as the model sees them; the genesis names it */
  declarations: Hash
  deps: Deps
}>

export const createProcessor = (given: ProcessorDeps): Processor => {
  const deps: Deps = {
    tape: given.tape,
    model: given.model,
    tools: [...INSTRUCTIONS, ...given.tools],
    limits: given.limits ?? LIMITS,
    policy: given.policy ?? POLICY,
  }
  // the device table in memory: written once per composition, identical lists collapse onto one record
  const declarations = deps.tape.append(declarationsOf(deps.tools))
  const processor: Processor = {
    genesis: (content) => {
      // the roles the content says (the port's image/previous), and `tools` — the declarations — added by the processor
      const said = content.find((part) => part.kind === "json")
      const roles = { ...(said?.kind === "json" && isJsonRecord(said.value) ? said.value : {}), [DECLARATIONS]: declarations }
      const blocks = new Set<string>(content.flatMap((part) => (part.kind === "block" ? [part.block as string] : [])))
      const named: Content = [
        ...content.filter((part) => part.kind === "text"),
        { kind: "json", value: roles },
        ...content.filter((part) => part.kind === "block"),
        ...(blocks.has(declarations as string) ? [] : [{ kind: "block" as const, block: declarations }]),
      ]
      const head = deps.tape.append(draftOf({ kind: "data", content: named }, "processor"))
      return { head, base: head, tag: head, frame: undefined, env: undefined }
    },
    step: (registers) => step(deps, registers),
    run: async (registers, options) => {
      const end = await run(deps, registers, options)
      given.ref.write(end.head)
      return end
    },
    replay: (head) => replay(deps.tape, head, deps.limits),
    compile: (registers) => compile(deps.tape, registers, permittedOf(deps.tape.read, registers), deps.limits),
    snapshot,
    restore: (head) => {
      const registers = registersOf(deps.tape.read, head)
      // a closed call's record standing as the head is a child about to run: the record is its head, base and frame
      // (the loop enters the child the moment the call is recorded; a power-off in between restores the same)
      return frameCallOf(deps.tape.read, head)?.tool === CALL ? { head, base: head, tag: registers.tag, frame: head, env: undefined } : registers
    },
    ref: given.ref,
    declarations,
    deps,
  }
  return processor
}
