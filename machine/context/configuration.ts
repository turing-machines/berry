import type {GenerationInput} from '../models/generation.ts'
import type {Json} from '../memory/value.ts'
import {boundedProjection} from './projection.ts'

export function configurationInput(input: GenerationInput, configuration: Json, maximum: number): Json {
  const last = input.turns.at(-1)
  return boundedProjection({configuration, request: {
    purpose: 'generation_configuration', context: input.observation?.context ?? {completed_turns: input.turns.length},
    tools: input.tools.map(tool => tool.name), structured_output: input.output !== undefined,
    notice: 'Evidence contains bounded JSON text previews for choosing execution settings. Incomplete previews are not full task evidence. Original routine input and tool definitions remain unchanged. Each preview records its source identity, full encoded size and completeness; use those signals to choose only enabled settings from the supplied catalog. An incomplete preview does not authorize a task verdict, input rewrite or smaller substitute evidence. Omitted configuration fields retain their declared defaults for this decision.',
  }}, {instructions: input.instructions, input: input.input ?? null, summary: input.summary ?? null,
    messages: input.messages ?? [], notifications: input.notifications ?? [],
    latest_exchange: last ? {response: {status: last.response.status, text: last.response.text, calls: last.response.calls}, results: last.results} : null}, maximum)
}
