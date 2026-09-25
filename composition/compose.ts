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
import { composeRoutines } from '../routines/compose.ts'
import type { ContextPolicy } from '../routines/routine.ts'

export function compose(path: string, native?: Readonly<{
  sources: readonly string[]; entry?: string; catalog: ModelCatalog; permissions?: readonly string[]
  context?: ReadonlyMap<string, ContextPolicy>
}>) {
  const bindings: Binding[] = [
    { id: 'word-count', version: '1', tool: new WordCount() },
  ]
  let entry = { target: 'text-report', permissions: ['word-count'] as readonly string[] }
  if (native) {
    const definitions = native.sources.map(parseRoutine)
    const entryId = native.entry ?? (definitions.length === 1 ? definitions[0]!.definition.name : undefined)
    if (!entryId || !definitions.some(source => source.definition.name === entryId)) throw new Error('Choose an entry from the loaded routine names')
    // The trusted host installs one code Tool; directory contents cannot import code.
    const permissions = native.permissions ?? [...bindings, ...native.catalog.bindings].map(binding => binding.id)
      .concat(definitions.map(source => source.definition.name))
    const routines = composeRoutines(definitions, native.catalog, bindings, permissions, native.context)
    const routine = routines.find(routine => routine.binding.id === entryId)!
    bindings.push(...native.catalog.bindings, ...routines.map(routine => routine.binding))
    entry = { target: routine.binding.id, permissions: routine.permissions }
  } else bindings.push({ id: 'text-report', version: '1', definition, step: report })
  const history = new History(new FileStore(path), randomUUID)
  try {
    return { machine: new Machine(new Control(history, bindings, new SystemClock(), 4)), entry }
  } catch (error) {
    history.close()
    throw error
  }
}
