import {ControlledClassification} from './model-resource.ts'
import {readFileSync} from 'node:fs'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {type ClassificationDescriptor} from '../../machine/models/descriptor.ts'
import type {ClassificationInput} from '../../machine/models/classification.ts'
import type {Json} from '../../machine/memory/value.ts'
import {parseSource} from '../../native/parse.ts'
import {isRoutine} from '../../native/definition.ts'

export const taskSources = () => ['main', 'round', 'review/check', 'finish'].map(name => ({
  path: `task/${name}.md`, content: readFileSync(`bundles/task/${name}.md`, 'utf8'),
}))
export const taskDefinitions = () => taskSources().map(item => {
  const source = parseSource(item.content)
  if (!isRoutine(source)) throw new Error('Task fixture requires routines')
  return source
})
export const taskDescriptor: ClassificationDescriptor = {connection: 'task_classifier', version: '1', provider: 'controlled', id: 'task',
  operation: 'classification', input_modalities: ['text'], output_modalities: ['decisions'], interaction: 'request',
  context_length: 100000, settings: {type: 'object', additionalProperties: false}, defaults: {}, pricing: null,
  source: 'Controlled task decisions', observed_at: '2026-09-30'}
export function classified(input: ClassificationInput, values: Record<string, string>) {
  return {isError: false, content: {answers: Object.fromEntries(Object.entries(input.questions).map(([name, question]) => {
    const choice = values[name]!
    return [name, {type: 'choice', choice, confidence: 1,
      probabilities: Object.fromEntries(Object.keys(question.criteria!).map(label => [label, label === choice ? 1 : 0]))}]
  })), usage: {}, metadata: null} as Json}
}
export function taskCatalog(decide: (input: any) => {decision: string; reason: string}) {
  return new ModelCatalog([new ControlledClassification(taskDescriptor, {
    definition: {name: 'classify', description: 'Controlled task classification'},
    prepare: input => input as Json,
    async execute(args) {
      const input = args as ClassificationInput
      return classified(input, decide((input.state as {input: unknown}).input))
    },
  }, {identity: 'controlled-model'})])
}
