import {isObject} from '../../utils/object.ts'
import {epochStateSchema, type EpochState} from './epoch.ts'
import type {Value} from '../memory/value.ts'
import {operationSchema, type Operation, type ContractDefinition, type Schema} from '../linking/contract.ts'
import {toolProgress, turnSchema, type Turn} from './turn.ts'
import {generationResultSchema, isGenerationOutput} from './generation-result.ts'
import {turnObservationProperties, type TurnObservation} from './turn-observation.ts'

export type GenerationInput = TurnObservation & Readonly<{instructions: string; input: Value;
  epoch?: EpochState; portable?: number; turns: readonly Turn[]; tools: readonly Operation[];
  deferredTools?: readonly string[];
  // The routine supplies its result contract; adapters translate it and the
  // selected model settings without changing provider/access selection.
  output: Schema; config: Readonly<Record<string, Value>>;
  // Explicitly publish answer fragments on this Call's output. The consumer
  // drains that bounded endpoint and still observes the separate final outcome.
  stream?: boolean}>

// Validate all retained turns and return the portable boundary index.
// Turns [0..portable-1] replay natively from public fields without provider
// signed state; turns [portable..N-1] replay verified native provider state.
export function validateTurns(input: GenerationInput): number {
  const portable = input.portable ?? 0
  if (portable < 0 || portable > input.turns.length) throw new Error('Portable turn prefix exceeds retained window')
  toolProgress(input.turns, input.notifications, input.epoch?.pending)
  const last = input.turns.at(-1)
  if (last && last.results.length !== last.response.calls.length) throw new Error('Incomplete tool exchange')
  return portable
}

// A generation operation has an ordinary binding and Call. Provider selection
// and credentials belong to that supplied implementation, not to this request.
export const generation: ContractDefinition = {
  description: 'Generate an answer or request tool calls from the supplied conversation and output schema.',
  input: {type: 'object', additionalProperties: false, required: ['instructions', 'input', 'turns', 'tools', 'notifications', 'output', 'config'],
    properties: {epoch: epochStateSchema, portable: {type: 'integer', minimum: 0}, instructions: {type: 'string'}, input: {}, stream: {type: 'boolean'},
      turns: {type: 'array', items: turnSchema}, output: {type: 'object'}, config: {type: 'object'},
      ...turnObservationProperties,
      tools: {type: 'array', items: operationSchema},
      deferredTools: {type: 'array', uniqueItems: true, items: {type: 'string', minLength: 1}}}},
  output: generationResultSchema,
}

const generationRequired = generation.input!.required as readonly string[]

// Single source of truth for identifying a generation supplier contract.
export function isGenerationContract(contract: unknown): boolean {
  if (!isObject(contract) || !isObject(contract.input) || !isObject(contract.output)) return false
  const fields = contract.input.required
  return Array.isArray(fields) && generationRequired.every(field => fields.includes(field)) && isGenerationOutput(contract.output as Readonly<Record<string, Value>>)
}
