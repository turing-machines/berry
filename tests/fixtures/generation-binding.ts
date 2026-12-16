import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {GenerationResult} from '../../runtime/models/generation-result.ts'
import {generation, type GenerationInput} from '../../runtime/models/generation.ts'

export function generationBinding(reply: (request: GenerationInput, signal: AbortSignal) => Promise<GenerationResult>): BindingDefinition {
  return {...generation, id: 'model.generation', body: {kind: 'generation', provider: 'mock', model: 'mock'},
    executor: {async execute(ctx) {
      return {status: 'completed', value: await reply(ctx.input as GenerationInput, ctx.signal) as unknown as Value}
    }}}
}
