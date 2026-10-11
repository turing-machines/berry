import type {Json} from '../memory/value.ts'
import type {Target} from '../control/call.ts'
import type {GenerationResult, GenerationTurn} from './generation.ts'

// Public model observations supplied by an execution implementation. These are
// derived from its retained state; they are not a second context or a Step format.
// Provider continuation, private reasoning and source definitions stay private.
export type ModelTurn = Readonly<{
  id: string
  messages?: NonNullable<GenerationTurn['messages']>
  notifications?: NonNullable<GenerationTurn['notifications']>
  response: Pick<GenerationResult, 'text' | 'calls'>
}>
export type ModelContext = Readonly<{
  turns: readonly (ModelTurn & Readonly<{results: GenerationTurn['results']}>)[]
  pending?: ModelTurn
  // Before inference, an ordinary configuration child sees the original
  // messages being prepared, without inventing a model response or turn ID.
  messages?: NonNullable<GenerationTurn['messages']>
}>
export type ModelState = Readonly<{
  context?: ModelContext
  // Exact captured capabilities, including interfaces available on demand.
  // This is not the provider's current advertised Tool schema list.
  generation?: Readonly<{connection: string; tools: readonly Target[]}>
}>

export function readModelContext(value: Json): ModelContext {
  const context = (value as ModelState | null)?.context
  if (!context || !Array.isArray(context.turns) || !context.pending && !Array.isArray(context.messages)) throw new Error('Caller has no public model context')
  return context
}

export function readModelGeneration(value: Json): NonNullable<ModelState['generation']> {
  const generation = (value as ModelState | null)?.generation
  if (!generation || typeof generation.connection !== 'string' || !generation.connection || !Array.isArray(generation.tools)) {
    throw new Error('Caller has no captured model generation')
  }
  return generation
}
