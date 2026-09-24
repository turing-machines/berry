import type { Address } from "../machine/record/address.ts"
import type { Contract } from "../machine/components/contract.ts"
import type { Registry } from "../machine/components/registry.ts"
import { RoutineOwner } from "./owner.ts"
import type { Routine } from "./routine.ts"

const BUILT_INS = new Set(["start"])

/** Installs routines. Every name a routine lists resolves to exactly one routine, code tool or built-in, so an
 * unknown or ambiguous name is refused here and never reaches a model. `model` binds each routine to the generator
 * that satisfies its need. Code tools must already be in the registry; each routine is registered with the owner
 * that runs it. */
export const install = (registry: Registry, input: Readonly<{ routines: readonly Routine[]; tools: readonly Contract[]; model: (routine: Routine) => Address }>): ReadonlyMap<string, RoutineOwner> => {
  const names = new Map<string, Readonly<{ contract: Contract; routine: boolean }>>()
  const components = [...input.routines.map(routine => ({ contract: routine.contract, routine: true })), ...input.tools.map(contract => ({ contract, routine: false }))]
  for (const component of components) {
    const name = component.contract.name
    if (BUILT_INS.has(name)) throw new Error(`${name} is the name of a built-in`)
    if (names.has(name)) throw new Error(`two components are named ${name}`)
    names.set(name, component)
  }
  const owners = new Map<string, RoutineOwner>()
  for (const routine of input.routines) {
    const listed = routine.tools.filter(name => !BUILT_INS.has(name))
    const unknown = listed.find(name => !names.has(name))
    if (unknown !== undefined) throw new Error(`routine ${routine.contract.name} lists ${unknown}, which names nothing`)
    const owner = new RoutineOwner(routine, input.model(routine), listed.map(name => names.get(name)!.contract), listed.filter(name => names.get(name)!.routine))
    registry.add(routine.contract, { owner, wants: owner.wants })
    owners.set(routine.contract.name, owner)
  }
  return owners
}
