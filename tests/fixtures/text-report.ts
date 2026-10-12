import type { StepHandler } from '../../machine/control/step.ts'
import type { ToolDefinition } from '../../machine/control/tool-definition.ts'

// Controlled host Step witness, supplied explicitly by its test.
export const definition: ToolDefinition = {
  name: 'text-report', description: 'Report the word count of the supplied text.', input: { type: 'string' },
}

export const report: StepHandler = ({ state, input, results }) => {
  if (state === null) return { state: 'counting', consume: [], calls: [{ target: 'word-count', args: input! }] }
  const result = results[0]
  if (!result) throw new Error('Missing word count result')
  return { state: 'done', consume: [result.id], calls: [], result: result.outcome.status === 'completed'
    ? { status: 'completed', content: `Words: ${result.outcome.content}` } : result.outcome }
}
