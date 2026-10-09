import type {Machine} from '../machine/machine.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {isObject} from '../utils/object.ts'

export type DelegatedBindings = Readonly<{configurations: readonly Json[]; bindings: readonly Binding[]; activate?(): void}>

// Reconstruct immutable constructor inputs over an owner's existing lifecycle.
// Installations still verifies the whole preparation before publishing Targets.
export async function retainDelegatedBindings(machine: Machine, grants: readonly string[],
  create: (grants: readonly string[], captured?: Json) => DelegatedBindings, predecessors: () => AsyncIterable<readonly string[]>,
  readGrants: (value: Json) => Promise<unknown> = async value => isObject(value) ? value.grants : undefined) {
  const current = create(grants), names = new Set(current.bindings.map(binding => binding.id))
  const expected = new Map(machine.installations.flatMap(item => item.installation.bindings)
    .filter(target => names.has(target.id)).map(target => [address(target), target]))
  const retained = new Map<string, Binding>(), memory = new Memory(), captures = new Set<string>()
  const accept = (candidate: DelegatedBindings, capture = false) => {
    for (const binding of candidate.bindings) {
      const key = address(targetOf(binding))
      if (expected.delete(key)) {retained.set(key, binding); capture = true}
    }
    if (capture) {
      candidate.activate?.()
      for (const configuration of candidate.configurations) captures.add(memory.put(configuration))
    }
  }
  accept(current, true)
  const allowed = (value: unknown): value is readonly string[] => Array.isArray(value)
    && value.every(id => typeof id === 'string' && grants.includes(id)) && new Set(value).size === value.length
  for (const target of [...expected.values()]) {
    const captured = await machine.value(target.version).catch(error => {
      if (error instanceof Error && error.message.startsWith('Unknown value')) return undefined
      throw error
    })
    // Some captured constructors have no delegated ceiling (for example a
    // static HTTP driver set). The current ceiling is still a bounded candidate;
    // only a complete original Target match can admit its reconstruction.
    if (captured !== undefined) accept(create(grants, captured))
    const held = captured === undefined ? undefined : await readGrants(captured)
    if (allowed(held)) accept(create(held, captured))
  }
  // Before constructor capture, only actual saved ceilings are candidates.
  // A candidate must reproduce every field of the original Target, not its name.
  if (expected.size) for await (const previous of predecessors()) {
    if (allowed(previous)) accept(create(previous))
    if (!expected.size) break
  }
  await machine.admit(exportBundle(memory, memory.put([...captures].map(reference))))
  return retained
}
