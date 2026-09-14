import { compileSeed } from "../composition/seed.ts"
import type { ContextDescriptorSource } from "../compiler/source-format.ts"
import { importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"

export type Plan = Readonly<{ id: string; bias: number; children: readonly Plan[]; mode?: "pipeline" }>
export type DeepScenario = Readonly<{ name: string; dynamic: boolean; plan: Plan }>
const node = (id: string, bias: number, ...children: readonly Plan[]): Plan => ({ id, bias, children })
const chain = (prefix: string, depth: number, leaf: Plan): Plan => depth === 0 ? leaf : node(`${prefix}_${depth}`, depth % 2 === 0 ? depth : -depth, chain(prefix, depth - 1, leaf))
const shared = node("shared", 11)
const reused = chain("reused", 3, node("alias_leaf", 7))

export const deepScenarios: readonly DeepScenario[] = [
  { name: "asymmetric-seven", dynamic: false, plan: node("root", 3,
    shared, chain("middle", 2, shared), chain("deep", 6, node("deep_leaf", 19))) },
  { name: "recursive-six", dynamic: true, plan: node("root", -2,
    node("short", 5), node("fork", 3, node("side", -7), chain("recursive", 4, node("bottom", 23)))) },
  { name: "dependent-five", dynamic: false, plan: {
    id: "root", bias: 4, mode: "pipeline", children: [
      chain("producer", 4, node("source", 13)),
      node("transform", -3, node("left", 5), chain("uneven", 2, node("right", 17))),
      node("audit", 2),
    ],
  } },
  { name: "shared-dag-five", dynamic: true, plan: node("root", 1,
    node("pair", 2, reused, reused), node("other", -4, node("quick", 3), reused)) },
]

// The oracle evaluates the finite task independently of scheduling and memory.
export const expectedTotal = (plan: Plan, incoming = 0): number => plan.mode === "pipeline"
  ? plan.bias + plan.children.reduce((value, child) => expectedTotal(child, value), incoming)
  : plan.bias + incoming + plan.children.reduce((total, child) => total + expectedTotal(child), 0)
export const planDepth = (plan: Plan): number => Math.max(0, ...plan.children.map(child => 1 + planDepth(child)))
export const planSize = (plan: Plan): number => 1 + plan.children.reduce((total, child) => total + planSize(child), 0)

const instructions = (dynamic: boolean): string => `Evaluate the addressed task in this invocation's argument.
Argument fields: task is a task Block address; ${dynamic ? "self is this context descriptor's address; " : ""}previous, when present, is an earlier result Block address.
Load task to obtain {id,bias,mode,children}. Each child entry contains its task address${dynamic ? "" : " and tool name"}. Load previous if supplied to obtain its total.
If task.requiresPrevious is true and argument.previous is absent, finish with {"error":"missing argument: previous; retry this stage with the preceding successful result address"}. Do not compute a stage result from a missing required input.
For mode parallel: invoke every listed child in one response, including repeated entries. Each child receives {task:child.task${dynamic ? ",self:argument.self" : ""}}. Keep the original child list order when assembling results, regardless of completion order. total = bias + previous.total (or 0) + sum of child totals.
For mode pipeline: invoke children sequentially in list order. The first receives previous only if this invocation received it; each later child receives previous equal to the preceding child's RESULT address. total = bias + last child's total, or bias + previous.total (or 0) if there are no children.
${dynamic ? "Invoke each child with call {tool:argument.self,argument:{task:child.task,self:argument.self,previous:... when needed}}." : "Invoke each child by its listed tool name with {task:child.task,previous:... when needed}."}
An empty children list requires no child calls. Once a child call returned its result, use that result for its list position.
If a child returns an error, correct its arguments and retry that stage. An error is not a successful stage result: do not include it in children or pass it as previous. Keep results of other completed stages.
The result object is {id:task.id,total:computed number,children:[child RESULT addresses in list order]}. Preserve duplicate entries in this array. If previous was supplied, include previous:argument.previous in the result object as well. For task.id root, store this object, load the stored address to verify the artifact, then finish with its address as your final message. Other tasks finish by writing the result object as their final message. Normal completion delivers that message and its address to the caller; visible sha256 references in it are carried as graph edges. A child may instead hand off a stored artifact: load its stated address for the object. Use the child's result message address or the artifact address it hands off. Do not substitute a task address or a child's nested descendant address for its own result.`

export const prepareDeep = (memory: Memory, scenario: DeepScenario) => {
  const plans = new Map<string, Plan>()
  const requiredPrevious = new Map<string, boolean>()
  const collect = (plan: Plan, required = false): void => {
    plans.set(plan.id, plan)
    requiredPrevious.set(plan.id, (requiredPrevious.get(plan.id) ?? true) && required)
    plan.children.forEach((child, index) => collect(child, plan.mode === "pipeline" && index > 0))
  }
  collect(scenario.plan)
  const definition = (name: string, tools: readonly string[]): ContextDescriptorSource => ({
    name, description: "Evaluate one addressed task and return its linked result artifact.", tools,
    parameters: { type: "object", properties: {
      task: { type: "string" }, previous: { type: "string", description: "The preceding successful result address; required for dependent stages." }, ...(scenario.dynamic ? { self: { type: "string" } } : {}),
    }, required: scenario.dynamic ? ["task", "self"] : requiredPrevious.get(name) ? ["task", "previous"] : ["task"], additionalProperties: false },
    body: instructions(scenario.dynamic),
  })
  const definitions = scenario.dynamic ? [definition("walk", [])] : [...plans.values()].map(plan => definition(plan.id, [...new Set(plan.children.map(child => child.id))]))
  const bundle = compileSeed(new Map(definitions.map(held => [held.name, held])), scenario.dynamic ? "walk" : scenario.plan.id)
  const root = importBundle(memory, bundle)
  const tasks = new Map<string, string>()
  const persist = (plan: Plan): string => {
    const existing = tasks.get(plan.id)
    if (existing !== undefined) return existing
    const task = reference(appendValue(memory, {
      id: plan.id, bias: plan.bias, mode: plan.mode ?? "parallel",
      ...(requiredPrevious.get(plan.id) ? { requiresPrevious: true } : {}),
      children: plan.children.map(child => ({ task: persist(child), ...(scenario.dynamic ? {} : { tool: child.id }) })),
    }))
    tasks.set(plan.id, task)
    return task
  }
  const argument = appendValue(memory, { task: persist(scenario.plan), ...(scenario.dynamic ? { self: reference(root) } : {}) })
  return { bundle, root, argument, tasks }
}
