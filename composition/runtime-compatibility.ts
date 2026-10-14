import {FileStore} from '../adapters/stores/file.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {History} from '../machine/history/history.ts'
import type {Store} from '../machine/history/store.ts'
import {State} from '../machine/history/state.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {Installations} from '../machine/installations.ts'
import {ComponentManager} from '../machine/components.ts'
import {address, immutable} from '../machine/memory/value.ts'
import {reviewUpdate, type UpdateReview} from '../machine/updates.ts'
import {distribution} from './distribution.ts'

export type RuntimeInspection = UpdateReview & Readonly<{
  contract: 'runtime-inspection-v1'
  candidate: string
  head: string
  revision: number
  verified: readonly string[]
  pendingExecutions: number
  unresolvedCalls: number
}>

// Owns only the lifetime of a candidate's read-only view. It never constructs
// components, installs a loader, pumps Control, or replaces a runtime artifact.
export class RuntimeCompatibility {
  readonly #history: History
  readonly #control: Control
  private constructor(history: History, control: Control) {this.#history = history; this.#control = control}

  static async open(source: string | Store): Promise<RuntimeCompatibility> {
    const history = await History.open(typeof source === 'string' ? new FileStore(source, {readOnly: true}) : source, () => {
      throw new Error('Runtime inspection requires an existing machine history')
    })
    try {
      const state = new State(history), bindings = new Bindings([])
      // These are retained-record readers, without vendor constructors or the
      // native loader's activation path.
      await Installations.open(history, bindings, state)
      const components = new ComponentManager(state, distribution.types.map(type => type.package))
      await components.open()
      for (const [id, plan] of await components.plan()) {
        if (plan.record.selection?.enabled && !plan.available)
          throw new Error(`Candidate cannot retain configured component ${id}: ${plan.reason}`)
      }
      const control = await Control.open(history, bindings, new SystemClock(), 1)
      return new RuntimeCompatibility(history, control)
    } catch (error) {await history.close(); throw error}
  }

  inspect(candidate: string, expectedHead?: string): RuntimeInspection {
    // The caller binds this value to verified artifact bytes. This reader does
    // not authenticate a publisher or prove which executable invoked it.
    if (!/^sha256:[a-f0-9]{64}$/.test(candidate)) throw new Error('Runtime inspection requires the exact candidate artifact digest')
    const head = address(this.#history.at(this.#history.revision - 1))
    if (expectedHead !== undefined && expectedHead !== head) throw new Error('The machine changed after update preparation; inspect its current head again')
    const evidence = {contract: 'runtime-inspection-v1' as const, candidate, head, revision: this.#history.revision,
      verified: ['history', 'state', 'execution-records', 'installation-records', 'component-records', 'configured-component-packages'],
      pendingExecutions: this.#control.executions.filter(execution => !execution.outcome).length,
      unresolvedCalls: this.#control.unresolvedCalls.length}
    return immutable({...evidence, ...reviewUpdate({owner: 'runtime', machineId: this.#history.machineId,
      generation: this.#history.generation, activation: 'restart', conditions: []}, {candidate}, evidence)})
  }

  close(): Promise<void> {return this.#control.close()}
}
