import type { Json } from "../machine/history/canonical.ts"
import { Tool, type ToolFields } from "../machine/components/tool.ts"

/** What a routine says about its model. It never names a provider, a wire id or a host. */
export type ModelNeed = Readonly<{ class: string; needs?: Json; effort?: string; select?: Json }>

export type RoutineFields = ToolFields & Readonly<{ text: string; model?: ModelNeed; tools?: readonly string[] }>

/** A routine's source: its tool definition, its text, the model it needs and the names of the tools it may use. */
export class Routine {
  readonly tool: Tool
  readonly text: string
  readonly model: ModelNeed
  readonly tools: readonly string[]

  constructor(fields: RoutineFields) {
    const { text, model, tools, ...definition } = fields
    this.tool = new Tool(definition)
    if (typeof text !== "string") throw new Error(`routine ${definition.name} has no text`)
    const names = tools ?? []
    if (new Set(names).size !== names.length) throw new Error(`routine ${definition.name} lists a tool twice`)
    if ((model?.class ?? "generator") !== "generator") throw new Error(`routine ${definition.name} needs a ${model?.class}, and only generator routines run yet`)
    this.text = text
    this.model = model ?? { class: "generator" }
    this.tools = Object.freeze([...names])
  }
}
