import type {Executor} from '../control/executor.ts'
import {modelBindingSlot} from '../models/config.ts'
import {readClassification, readClassificationInput} from '../models/classification.ts'
import {ClassificationOutput} from './classification-output.ts'
import type {RoutineSpec} from './spec.ts'

export function createClassificationExecutor({instructions, outputSchema}: Pick<RoutineSpec, 'instructions' | 'outputSchema'>): Executor {
  const output = outputSchema && Object.keys(outputSchema).length ? new ClassificationOutput(outputSchema) : undefined
  return {proposalsOnly: true, tools: () => [], async execute(ctx) {
    const supplied = output ? undefined : readClassificationInput(ctx.input)
    const questions = output?.questions ?? supplied!.questions
    if (ctx.resumption) {
      if (ctx.resumption.operation !== 'call') throw new Error('Expected the classifier outcome')
      const {outcome} = ctx.resumption
      if (outcome.status !== 'completed') return outcome
      return {status: 'completed', value: output ? output.decode(outcome.value) : readClassification(outcome.value, questions)}
    }
    if (output && !Object.keys(questions).length) return {status: 'completed', value: output.decode({answers: {}, usage: null, metadata: null})}
    return {continuation: {position: 'decision', state: null}, wait: {operation: 'call', binding: modelBindingSlot,
      input: {state: {instructions, input: supplied ? supplied.state : ctx.input}, questions},
      access: {permissions: [modelBindingSlot], calls: 1}}}
  }}
}
