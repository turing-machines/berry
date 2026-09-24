import { randomUUID } from 'node:crypto'
import { FileStore } from '../adapters/stores/file.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { WordCount } from '../bundles/text/word-count.ts'
import { definition, report } from '../bundles/text/report.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { Machine } from '../machine/machine.ts'

export function compose(path: string): Machine {
  const history = new History(new FileStore(path), randomUUID)
  try {
    return new Machine(new Control(history, [
      { id: 'word-count', version: '1', tool: new WordCount() },
      { id: 'text-report', version: '1', definition, step: report },
    ], new SystemClock(), 4))
  } catch (error) {
    history.close()
    throw error
  }
}
