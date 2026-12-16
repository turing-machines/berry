import {isObject} from '../../../utils/object.ts'
import type {ModelAdapter} from '../model.ts'
import {OpenRouterTranscription, type TranscriptionSelection} from './transcription.ts'
import {Model} from '../model.ts'
import {transcriptionKind} from '../../../runtime/models/transcription.ts'
import {OpenRouterClassification} from './classification.ts'
import {OpenRouterGeneration} from './generation.ts'
import {APIEmbedding} from '../embedding.ts'
import {modelProvider} from '../provider.ts'

export const create = modelProvider('openrouter', {
  'generation': (settings, access, send, log, admit) => new OpenRouterGeneration(settings as ConstructorParameters<typeof OpenRouterGeneration>[0], access, send, log, admit),
  'classification': (settings, access, send, log, admit) => new OpenRouterClassification(settings as ConstructorParameters<typeof OpenRouterClassification>[0], access, send, log, admit),
  'embedding': (settings, access, send, log, admit) => new APIEmbedding(settings as ConstructorParameters<typeof APIEmbedding>[0], access, send, log, admit),
})

export const openrouter: ModelAdapter = {key: 'OPENROUTER_API_KEY', keyUrl: 'https://openrouter.ai/settings/keys',
  connection: key => new Request('https://openrouter.ai/api/v1/key', {headers: {authorization: 'Bearer ' + key}, redirect: 'error'}),
  catalog: new URL('./models.yaml', import.meta.url), create,
  options(values, model) {
    const {extra_body, stream_timeout, ...defaults} = values
    return {defaults, structuredOutput: model.structured_output, routing: isObject(extra_body) ? extra_body.provider : {},
      ...(stream_timeout === undefined ? {} : {streamTimeout: stream_timeout})}
  },
  transcription(id, row, access, send, log) {
    const selected = row as TranscriptionSelection
    const recognizer = new OpenRouterTranscription(selected, access, send, log)
    return new Model('openrouter', selected.id, transcriptionKind, recognizer.binding(id))
  },
}
