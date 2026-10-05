import type {Assembly} from './assembly.ts'
import type {HostChannel} from '../server/channel.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {Machine} from '../machine/machine.ts'
import {agentId} from '../machine/agents.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {packageContent} from '../machine/package.ts'

// Public declarations remain visible before preparation succeeds. Read metadata
// only from this machine's retained assembly, never from newer distribution defaults.
export class AssemblyStatus implements HostChannel {
  readonly name = 'assembly'
  readonly #machine: Machine
  readonly #pending: readonly Readonly<{id: string; reason: string; agents: readonly Readonly<{id: string; name: string; title: string; description: string}>[]}>[]
  readonly #clock: Clock
  constructor(machine: Machine, assembly: Assembly, clock: Clock) {
    this.#machine = machine; this.#clock = clock
    this.#pending = (assembly.pending ?? []).map(item => {
      const source = assembly.installations.find(source => source.id === item.id)!
      const {memory, root} = importBundle(source.bundle)
      const declarations = packageContent(ref => memory.get(ref), root).package?.agents ?? {}
      return {...item, agents: Object.entries(declarations).map(([name, declaration]) => ({
        id: agentId(item.id, name), name, title: declaration.title, description: declaration.description,
      }))}
    })
  }
  async read(signal: AbortSignal) {
    signal.throwIfAborted()
    return {pending: this.#pending.filter(item => !this.#machine.selections.some(selected => selected.id === item.id))}
  }
  async send(): Promise<never> {throw new Error('Assembly observations are read-only. Configure the required resources and reopen the host to retry absent defaults.')}
  async *subscribe(signal: AbortSignal) {
    // Selection/removal is observed without retrying preparation or creating work.
    while (!signal.aborted) {yield await this.read(signal); await this.#clock.wait(1000, signal)}
  }
}
