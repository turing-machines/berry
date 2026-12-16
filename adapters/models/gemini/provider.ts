import type {ModelAdapter} from '../model.ts'
import {modelProvider} from '../provider.ts'
import {GeminiGeneration} from './generation.ts'

export const create = modelProvider('gemini', {
  'generation': (settings, access, send, log, admit) => new GeminiGeneration(settings as ConstructorParameters<typeof GeminiGeneration>[0], access, send, log, admit),
})

export const gemini: ModelAdapter = {key: 'GEMINI_API_KEY', keyUrl: 'https://aistudio.google.com/apikey',
  connection: key => new Request('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {headers: {'x-goog-api-key': key}, redirect: 'error'}),
  catalog: new URL('./models.yaml', import.meta.url), create}
