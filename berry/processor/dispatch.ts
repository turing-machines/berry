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

/** Dispatch semantics: reduce one recorded bundle to a deterministic result
 * spine. It owns no head and performs no model pass. */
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
    const external = decoded.calls.flatMap((call, at) => {
      if ((this.#semantics.builtin(call.tool) && call.tool !== "call") || decoded.faults.has(at)) return []
      const spellings = decoded.addresses.argumentReferences(call.args)
      // An outside operand asks for the transported value, exactly as a
      // scalar store part does: a copied receipt spelling cannot bind the
      // transport envelope (a live model handed write_directory the
      // read_directory receipt and was refused twice). A plural receipt
      // stays itself and meets the Tool's own domain check. The closed
      // `call` keeps verbatim references — the frame authenticates them.
      const references = call.tool === "call"
        ? spellings
        : new Map([...spellings].map(([word, address]) => [word, this.#semantics.transported(address)] as const))
      return [{ output: output.address, at, tool: call.tool, args: call.args, references }]
    })
    if (external.length > 0) return { registers, requests: external }
    return { registers: this.completeCalls(output, decoded, new Map()) }
  }

  /** All slots observe one pre-turn context. Completion timing is erased by
   * the recorded slot order before the successor head is returned. */
  completeCalls(output: Block, decoded: DispatchDecoded, external: ReadonlyMap<number, Content>): Registers {
    let lead = output.address
    let registers = this.#semantics.priorRegisters(output)
    for (const [at, call] of decoded.calls.entries()) {
      try {
        const rejected = decoded.faults.get(at)
        if (rejected !== undefined) throw rejected
        if (call.tool === "call") {
          const content = external.get(at)
          if (content === undefined) throw new ProcessorFault("invalid_registers", `call slot ${at} has no returned value`)
          lead = this.#semantics.appendResult(output, at, lead, content)
        } else if (this.#semantics.builtin(call.tool)) {
          const outcome = this.#semantics.execute(output, call, decoded.addresses)
          lead = this.#semantics.appendResult(output, at, lead, outcome.content, outcome.references)
          if (outcome.base !== undefined) registers = { ...registers, base: outcome.base }
        } else {
          const content = external.get(at)
          if (content === undefined) throw new ProcessorFault("invalid_registers", `tool slot ${at} has no answer`)
          lead = this.#semantics.appendResult(output, at, lead, content)
        }
      } catch (error) {
        const fault = error instanceof ProcessorFault
          ? error
          : new ProcessorFault("parse_failure", error instanceof Error ? error.message : "instruction failed", { cause: error })
        lead = this.#semantics.appendResult(output, at, lead, [{ kind: "json", value: { ok: false, error: { code: fault.code, message: fault.message } } }])
      }
      registers = { ...registers, head: lead }
    }
    return registers
  }
}
