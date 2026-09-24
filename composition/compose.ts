import { randomUUID } from 'node:crypto'
import { FileStore } from '../adapters/stores/file.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { WordCount } from '../bundles/text/word-count.ts'
import { definition, report } from '../bundles/text/report.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'
import type { ModelCatalog } from '../machine/models/catalog.ts'
import { parseRoutine } from '../routines/parse.ts'
import { Routine } from '../routines/routine.ts'

export function compose(path: string, native?: Readonly<{ source: string; catalog: ModelCatalog }>) {
  const bindings: Binding[] = [
    { id: 'word-count', version: '1', tool: new WordCount() },
    { id: 'text-report', version: '1', definition, step: report },
  ]
  let entry = { target: 'text-report', permissions: ['word-count'] as readonly string[] }
  if (native) {
    const routine = new Routine(parseRoutine(native.source), native.catalog, bindings)
    bindings.push(...native.catalog.bindings, routine.binding)
    entry = { target: routine.binding.id, permissions: routine.permissions }
  }
  const history = new History(new FileStore(path), randomUUID)
  try {
    return { machine: new Machine(new Control(history, bindings, new SystemClock(), 4)), entry }
  } catch (error) {
    history.close()
    throw error
  }
}
