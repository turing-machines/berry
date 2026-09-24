import type { Json } from "../machine/record/canonical.ts"
import { Contract, type ContractFields } from "../machine/components/contract.ts"

/** What a routine says about its model. It never names a provider, a wire id or a host. */
export type ModelNeed = Readonly<{ class: string; needs?: Json; effort?: string; select?: Json }>

export type RoutineFields = ContractFields & Readonly<{ text: string; model?: ModelNeed; tools?: readonly string[] }>

/** A routine's source: its contract, its text, the model it needs and the names of the tools it may use. */
export class Routine {
  readonly contract: Contract
  readonly text: string
  readonly model: ModelNeed
  readonly tools: readonly string[]

  constructor(fields: RoutineFields) {
    const { text, model, tools, ...contract } = fields
    this.contract = new Contract(contract)
    if (typeof text !== "string") throw new Error(`routine ${contract.name} has no text`)
    const names = tools ?? []
    if (new Set(names).size !== names.length) throw new Error(`routine ${contract.name} lists a tool twice`)
    if ((model?.class ?? "generator") !== "generator") throw new Error(`routine ${contract.name} needs a ${model?.class}, and only generator routines run yet`)
    this.text = text
    this.model = model ?? { class: "generator" }
    this.tools = Object.freeze([...names])
  }
}
