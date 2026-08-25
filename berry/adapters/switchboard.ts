import type { Address } from "../memory/address.ts"
import type { Completion } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"

export type ModelSwitchboardOptions = Readonly<{
  register: () => Address | undefined
  memory: Memory
  fallback: Model
  backend: (name: string) => Model | undefined
}>

/** Late-bound model register, with cached model objects and explicit fallback. */
export class ModelSwitchboard implements Model {
  readonly #options: ModelSwitchboardOptions
  readonly #models = new Map<string, Model>()

  constructor(options: ModelSwitchboardOptions) {
    this.#options = options
  }

  complete(context: Context, signal?: AbortSignal, observe?: boolean): Promise<Completion> {
    const address = this.#options.register()
    if (address === undefined) return this.#options.fallback.complete(context, signal, observe)
    const block = this.#options.memory.get(address)
    const name = block?.content.filter((part) => part.kind === "text").map((part) => part.kind === "text" ? part.text : "").join("\n").trim() ?? ""
    if (name === "") return this.#options.fallback.complete(context, signal, observe)
    let model = this.#models.get(name)
    if (model === undefined) {
      model = this.#options.backend(name)
      if (model === undefined) return this.#options.fallback.complete(context, signal, observe)
      this.#models.set(name, model)
    }
    return model.complete(context, signal, observe)
  }
}
