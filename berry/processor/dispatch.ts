import type { Address } from "../memory/address.ts"
import type { Block, Call, Completion, Content } from "../memory/block.ts"
import type { Context, Registers } from "./compile.ts"
import { ProcessorFault } from "./fault.ts"
import type { Resolver } from "./resolver.ts"
import type { ToolRequest } from "./port.ts"

export type DispatchDecoded = Readonly<{
  calls: readonly Call[]
  addresses: Resolver
  faults: ReadonlyMap<number, ProcessorFault>
}>

export type InstructionOutcome = Readonly<{
  content: Content
  base?: Address
  references?: readonly Address[]
}>

export type DispatchResult = Readonly<{
  registers: Registers
  requests?: readonly ToolRequest[]
}>

export type DispatcherOptions = Readonly<{
  semantics: Readonly<{
    appendFault(output: Block, at: number, fault: ProcessorFault, registers: Registers, lead?: Address): Registers
    appendResult(output: Block, at: number, lead: Address, content: Content, references?: readonly Address[]): Address
    block(address: Address): Block
    builtin(tool: string): boolean
    compile(registers: Registers): Context
    decode(completion: Completion, context: Context): DispatchDecoded
    execute(output: Block, call: Call, addresses: Resolver): InstructionOutcome
    halted(registers: Registers): boolean
    priorRegisters(output: Block): Registers
    returnFromFrame(registers: Registers, value: Address): Registers
    /** The scalar value projection over one resolved reference: a result
     * receipt carrying exactly one typed value denotes that value
     * recursively; anything else denotes itself. */
    transported(address: Address): Address
  }>
}>

/** Dispatch semantics under the uniform form: the instantaneous slots —
 * builtins and faults — land inline in slot order, the external slots
 * detach and land by arrival. It owns no head and performs no model pass. */
export class Dispatcher {
  readonly #semantics: DispatcherOptions["semantics"]

  constructor(options: DispatcherOptions) {
    this.#semantics = options.semantics
  }

  settleRecordedOutput(registers: Registers): DispatchResult | undefined {
    const block = this.#semantics.block(registers.head)
    if (block.body.kind !== "output" || this.#semantics.halted(registers)) return undefined
    // Register derivation has already authenticated the processor-minted fork
    // marker. Dispatcher consumes that one state fact instead of reconstructing
    // frame identity from the marker's scalar call syntax.
    if (registers.frame?.equals(registers.head) === true) return undefined
    const context = this.#semantics.compile(this.#semantics.priorRegisters(block))
    return this.dispatch(block, context, registers)
  }

  dispatch(output: Block, context: Context, registers: Registers): DispatchResult {
    if (output.body.kind !== "output") throw new ProcessorFault("invalid_registers", "dispatch requires an output Block")
    let decoded: DispatchDecoded
    try {
      decoded = this.#semantics.decode(output.body.completion, context)
    } catch (error) {
      const fault = error instanceof ProcessorFault ? error : new ProcessorFault("parse_failure", "the completion is not an instruction", { cause: error })
      return { registers: this.#semantics.appendFault(output, 0, fault, registers) }
    }

    if (decoded.calls.length === 0) {
      return { registers: registers.frame === undefined ? registers : this.#semantics.returnFromFrame(registers, output.address) }
    }
    const inline = this.#completeInline(output, decoded, registers)
    const external = this.externals(output, decoded, new Set())
    return external.length > 0 ? { registers: inline, requests: external } : { registers: inline }
  }

  /** ONE SPELLING of the external slot list: every non-builtin (and every
   * closed call) not yet answered. An outside operand asks for the
   * transported value, exactly as a scalar store part does: a copied
   * receipt spelling cannot bind the transport envelope. The closed `call`
   * keeps verbatim references — the frame authenticates them. */
  externals(output: Block, decoded: DispatchDecoded, answered: ReadonlySet<number>): readonly ToolRequest[] {
    return decoded.calls.flatMap((call, at) => {
      if ((this.#semantics.builtin(call.tool) && call.tool !== "call") || decoded.faults.has(at) || answered.has(at)) return []
      const spellings = decoded.addresses.argumentReferences(call.args)
      const references = call.tool === "call"
        ? spellings
        : new Map([...spellings].map(([word, address]) => [word, this.#semantics.transported(address)] as const))
      return [{ output: output.address, at, tool: call.tool, args: call.args, references }]
    })
  }

  /** The instantaneous slots land NOW, in slot order: builtin instructions
   * execute, rejected slots receive their faults; external slots leave no
   * record here — their results land by arrival. */
  #completeInline(output: Block, decoded: DispatchDecoded, registers: Registers): Registers {
    let lead = output.address
    let settled = registers
    for (const [at, call] of decoded.calls.entries()) {
      const rejected = decoded.faults.get(at)
      if (rejected !== undefined) {
        lead = this.#semantics.appendResult(output, at, lead, [{ kind: "json", value: { ok: false, error: { code: rejected.code, message: rejected.message } } }])
        settled = { ...settled, head: lead }
        continue
      }
      if (!this.#semantics.builtin(call.tool) || call.tool === "call") continue
      try {
        const outcome = this.#semantics.execute(output, call, decoded.addresses)
        lead = this.#semantics.appendResult(output, at, lead, outcome.content, outcome.references)
        if (outcome.base !== undefined) settled = { ...settled, base: outcome.base }
      } catch (error) {
        const fault = error instanceof ProcessorFault
          ? error
          : new ProcessorFault("parse_failure", error instanceof Error ? error.message : "instruction failed", { cause: error })
        lead = this.#semantics.appendResult(output, at, lead, [{ kind: "json", value: { ok: false, error: { code: fault.code, message: fault.message } } }])
      }
      settled = { ...settled, head: lead }
    }
    return settled
  }
}
