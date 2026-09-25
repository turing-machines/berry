import { WordCount } from '../bundles/text/word-count.ts'
import { definition, report } from '../bundles/text/report.ts'
import type { Binding } from '../machine/control/step.ts'

// Installed host code. An assembly selects these IDs; it cannot import code.
export function components(): readonly Binding[] {
  return [
    { id: 'word-count', version: '1', tool: new WordCount() },
    { id: 'text-report', version: '1', definition, step: report },
  ]
}
