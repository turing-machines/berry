import {Memory} from '../../machine/memory/memory.ts'
import {exportBundle} from '../../machine/memory/bundle.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {packageBundle, type AgentWelcome} from '../../machine/package.ts'
import {Installations, type CompositionLoader, type Entry} from '../../machine/installations.ts'
import {Machine} from '../../machine/machine.ts'
import {State} from '../../machine/history/state.ts'
import type {History} from '../../machine/history/history.ts'
import type {Control} from '../../machine/control/control.ts'
import {UnavailableBinding, type Bindings} from '../../machine/control/bindings.ts'

// Independent test language: an export refers to an explicitly supplied host
// Step. Public metadata still comes through the real package and installation.
export const hostAgentLoader: CompositionLoader = (read, root, permissions, resources) => {
  const entry = read(root) as Entry
  const required = new Set([entry.target, ...permissions])
  const bindings = resources.filter(binding => required.has(binding.id))
  if (bindings.length !== required.size || !bindings.some(binding => binding.id === entry.target && 'step' in binding)) {
    throw new UnavailableBinding('Host fixture binding is unavailable')
  }
  return {bindings, exports: [{...entry, permissions}]}
}

export const hostAgentId = (name: string) => `installation:${address(['host', name]).slice(7)}`

export async function installHostAgent(machine: Machine, entry: Readonly<{target: string; permissions: readonly string[]; conversation?: true}>, welcome?: AgentWelcome) {
  if (machine.selections.some(selection => selection.id === 'host')) return
  const memory = new Memory(), root = memory.put({name: entry.target, ...entry} as Json)
  const bytes = packageBundle(exportBundle(memory, root), {name: 'test/host', version: '1'}, {
    [entry.target]: {title: entry.target, description: 'Controlled host agent', entry: entry.target, ...(welcome === undefined ? {} : {welcome})},
  })
  const preparation = await machine.prepare(bytes, entry.permissions)
  await machine.selectInstallation('host', 0, preparation)
}

export async function hostAgentMachine(fixture: Readonly<{history: History; control: Control; bindings: Bindings}>,
  entry: Readonly<{target: string; permissions: readonly string[]; conversation?: true}>) {
  const state = new State(fixture.history), installations = await Installations.open(fixture.history, fixture.bindings, state)
  await installations.bind(hostAgentLoader)
  const machine = new Machine(fixture.control, installations, state)
  await installHostAgent(machine, entry)
  return machine
}
