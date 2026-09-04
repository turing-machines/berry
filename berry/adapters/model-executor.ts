import type { Executor } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import type { Context, Generation, Model } from "../processor/model.ts"
import type { Registers } from "../processor/registers.ts"

export type ModelSelection = (target: Address, registers: Registers) => Model

/** Connects replaceable Model computation to the machine's model executor Address. */
export class ModelExecutor implements Executor {
  readonly name = "model"
  readonly #select: ModelSelection

  constructor(select: ModelSelection) {
    this.#select = select
  }

  execute(context: Context, target: Address, registers: Registers, signal?: AbortSignal): Promise<Generation> {
    return this.#select(target, registers).generate(context, signal)
  }
}
