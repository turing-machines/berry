import type { Address } from "../machine/history/address.ts"
import type { Tool } from "../machine/components/tool.ts"
import type { Registry } from "../machine/components/registry.ts"
import { RoutinePolicy } from "./policy.ts"
import type { Routine } from "./routine.ts"

const BUILT_INS = new Set(["start"])

/** Installs routines. Every name a routine lists in its tools or hooks resolves to exactly one routine, code tool
 * or built-in, so an unknown or ambiguous name is refused here and never reaches a model. `model` binds each routine to the generator
 * that satisfies its need. Code tools must already be in the registry; each routine is registered with the policy
 * that runs it. */
export const install = (registry: Registry, input: Readonly<{ routines: readonly Routine[]; tools: readonly Tool[]; model: (routine: Routine) => Address }>): ReadonlyMap<string, RoutinePolicy> => {
  const names = new Map<string, Readonly<{ tool: Tool; routine: boolean }>>()
  const components = [...input.routines.map(routine => ({ tool: routine.tool, routine: true })), ...input.tools.map(tool => ({ tool, routine: false }))]
  for (const component of components) {
    const name = component.tool.name
    if (BUILT_INS.has(name)) throw new Error(`${name} is the name of a built-in`)
    if (names.has(name)) throw new Error(`two components are named ${name}`)
    names.set(name, component)
  }
  const policies = new Map<string, RoutinePolicy>()
  for (const routine of input.routines) {
    const listed = routine.tools.filter(name => !BUILT_INS.has(name))
    const unknown = listed.find(name => !names.has(name))
    if (unknown !== undefined) throw new Error(`routine ${routine.tool.name} lists ${unknown}, which names nothing`)
    const hooks = routine.hooks.Stop ?? []
    const unhooked = hooks.find(name => !names.has(name))
    if (unhooked !== undefined) throw new Error(`routine ${routine.tool.name} hooks Stop with ${unhooked}, which names nothing`)
    const policy = new RoutinePolicy(routine, input.model(routine), listed.map(name => names.get(name)!.tool), listed.filter(name => names.get(name)!.routine), hooks.map(name => names.get(name)!.tool))
    registry.add(routine.tool, { policy, wants: policy.wants })
    policies.set(routine.tool.name, policy)
  }
  return policies
}
