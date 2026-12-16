import {Control, type ControlOptions} from './control/control.ts'
import type {ClientGrant, PrepareEntry} from './control/client.ts'
import type {BindingDefinition} from './linking/binding.ts'
import {Linker, type Loading} from './linking/linker.ts'
import {Scheduler} from './scheduler/scheduler.ts'
import {SessionCatalog} from './control/session-catalog.ts'
import {accessBindings, type AccessPolicy} from './control/access-bindings.ts'
import {executionBindings} from './control/execution-bindings.ts'
import {stateBindings} from './control/state-bindings.ts'
import {contextBindings} from './context/read.ts'
import type {HistorySearch} from './control/history-search.ts'
import {historyQueries} from './observations/history-search.ts'
export {SessionCatalog}

export type RuntimeOptions = ControlOptions & Readonly<{
  bindings: readonly BindingDefinition[] | ((catalog: SessionCatalog) => readonly BindingDefinition[])
  loading?: Loading
  authorize?: AccessPolicy
  search?: HistorySearch
}>

// Hosts drive recovery through Control. Embedders expose only scoped clients.
export function assembleControl(options: RuntimeOptions): Control {
  const {bindings, limits, clock, log, loading, authorize, search} = options
  const {policy} = options
  const scheduler = new Scheduler(policy ? () => policy.current.config.dispatches : limits.dispatches, clock)
  const link = (control: Control, valueBytes: number) => new Linker(
    typeof bindings === 'function' ? bindings(control.catalog) : bindings,
    valueBytes, log, loading, [...stateBindings, ...contextBindings,
      ...executionBindings(control, authorize), ...accessBindings(control.catalog, authorize ?? (() => true))])
  return new Control(options, link, scheduler, historyQueries(search))
}

export class Runtime {
  readonly #control: Control

  constructor(options: RuntimeOptions) {
    this.#control = assembleControl(options)
  }

  connect(grant: ClientGrant, prepare?: PrepareEntry) {
    return this.#control.connect(grant, prepare)
  }

  close() {
    return this.#control.close()
  }
}
