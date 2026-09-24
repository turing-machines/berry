import type { Json } from "../machine/history/canonical.ts"
import { MODEL_CLASSES } from "../machine/components/endpoint.ts"
import { Tool, type ToolFields } from "../machine/components/tool.ts"

/** What a routine says about its model. It never names a provider, a wire id or a host. */
export type ModelNeed = Readonly<{ class: string; needs?: Json; effort?: string; select?: Json }>

/** The events a routine can hook, named as Claude Code names them. `Stop` fires when the routine's model gives a
 * final answer, and a hook that blocks it keeps the routine working. */
export const HOOK_EVENTS = ["Stop"] as const
export type HookEvent = (typeof HOOK_EVENTS)[number]
export type Hooks = Readonly<{ [event in HookEvent]?: readonly string[] }>

export type RoutineFields = ToolFields & Readonly<{ text: string; model?: ModelNeed; tools?: readonly string[]; hooks?: Hooks }>

/** A routine's source: its tool definition, its text, the model it needs and the names of the tools it may use.
 * The model's class, from the frontmatter, decides how the routine runs. On a generator it converses, calling
 * tools over several steps. On any other class it asks once, and the model's answer is its return. A realtime
 * model holds a duplex session, which no routine runs on yet. */
export class Routine {
  readonly tool: Tool
  readonly text: string
  readonly model: ModelNeed
  readonly tools: readonly string[]
  readonly hooks: Hooks
  readonly converses: boolean

  constructor(fields: RoutineFields) {
    const { text, model, tools, hooks, ...definition } = fields
    this.tool = new Tool(definition)
    if (typeof text !== "string") throw new Error(`routine ${definition.name} has no text`)
    const names = tools ?? []
    if (new Set(names).size !== names.length) throw new Error(`routine ${definition.name} lists a tool twice`)
    const need = model ?? { class: "generator" }
    if (!MODEL_CLASSES.includes(need.class)) throw new Error(`routine ${definition.name} needs a ${need.class}, which is not a model class`)
    if (need.class === "realtime") throw new Error(`routine ${definition.name} needs a realtime model, and no routine runs on one yet`)
    this.converses = need.class === "generator"
    if (!this.converses && names.length > 0) throw new Error(`routine ${definition.name} runs on a ${need.class}, and only a routine on a generator calls tools`)
    for (const [event, listed] of Object.entries(hooks ?? {})) {
      if (!HOOK_EVENTS.includes(event as HookEvent)) throw new Error(`routine ${definition.name} hooks ${event}, which is not a hook event`)
      if (new Set(listed).size !== listed.length) throw new Error(`routine ${definition.name} lists a ${event} hook twice`)
      if (!this.converses && listed.length > 0) throw new Error(`routine ${definition.name} runs on a ${need.class}, which answers once and cannot be kept from stopping`)
    }
    this.text = text
    this.model = need
    this.tools = Object.freeze([...names])
    this.hooks = Object.freeze({ ...(hooks ?? {}) })
  }
}
