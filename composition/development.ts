import type { Machine } from '../machine/machine.ts'
import type { DevelopmentAccess } from '../routines/development.ts'

// This is the actual injected object, not a type assertion over owner access.
// Authoring has no close, reconciliation, arbitrary start or input authority.
export function developmentAccess(machine: Machine): DevelopmentAccess {
  return Object.freeze({
    get installations() { return machine.installations },
    get selections() { return machine.selections },
    selectInstallation: machine.selectInstallation.bind(machine),
    admit: machine.admit.bind(machine), install: machine.install.bind(machine),
    export: machine.export.bind(machine), startInstalled: machine.startInstalled.bind(machine),
    inspect: machine.inspect.bind(machine), observe: machine.queries.observe, atCall: machine.queries.atCall,
  })
}
