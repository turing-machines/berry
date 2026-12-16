import {Model, defaultOutputTokens, type ModelSupplier} from '../model.ts'
import {boundedResponse} from '../../http/bounded-response.ts'
import {orderEffortLevels, type EffortLevel} from '../../../runtime/models/effort.ts'
import {isObject} from '../../../utils/object.ts'
import {OpenAIGeneration} from './generation.ts'
import {APIEmbedding} from '../embedding.ts'
import {openAIEndpoint} from './client.ts'

// OpenAI's /v1/models endpoint for API keys omits reasoning capability metadata.
// Map Responses API reasoning model families to their supported effort levels.
function openAIModelEfforts(base: string): readonly EffortLevel[] {
  if (/(?:^|-)chat(?:-|$)/.test(base)) return []
  if (/^o[134](?:-|$)/.test(base)) return ['low', 'medium', 'high']
  if (/^gpt-5(?:\.0)?(?:-|$)/.test(base)) return ['minimal', 'low', 'medium', 'high']
  if (/^gpt-5\.1(?:-|$)/.test(base)) return ['none', 'low', 'medium', 'high']
  if (/^gpt-5\.[2-9](?:[-.]|$)/.test(base)) return ['none', 'low', 'medium', 'high', 'xhigh']
  if (/^gpt-6(?:\.0)?(?:-|$)/.test(base)) return ['none', 'low', 'medium', 'high', 'xhigh', 'max']
  if (/^gpt-(?:6\.[1-9]|[7-9])(?:[-.]|$)/.test(base)) return ['low', 'medium', 'high', 'xhigh', 'max']
  return []
}

function openAIModelContextTokens(base: string): number | undefined {
  if (/^gpt-(?:6|7|8|9)(?:[-.]|$)/.test(base)) return 1050000
  if (/^gpt-5(?:[-.]|$)/.test(base)) return 400000
  if (/^gpt-4\.1(?:[-.]|$)/.test(base)) return 1047576
  if (/^o[134](?:-|$)/.test(base)) return 200000
  if (/^gpt-4o(?:[-.]|$)/.test(base)) return 128000
  return undefined
}

function openAIModelMaxOutputTokens(base: string): number {
  if (/^gpt-(?:5|6|7|8|9)(?:[-.]|$)/.test(base)) return 128000
  if (/^o[134](?:-|$)/.test(base)) return 100000
  return 32768
}

export const openai: ModelSupplier = {
  id: 'openai', login: 'chatgpt', key: 'OPENAI_API_KEY', keyUrl: 'https://platform.openai.com/api-keys',
  async discover(access, signal, log, send = fetch) {
    const response = await send(openAIEndpoint + '/models', {signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: 'error',
      headers: {authorization: 'Bearer ' + await access.key(signal), accept: 'application/json'}})
    if (!response.ok) {await response.body?.cancel(); throw new Error('OpenAI refused model discovery (HTTP ' + response.status + ')')}
    const body = await boundedResponse(response, 4194304, 'OpenAI catalog exceeds capacity').json()
    const plan = Array.isArray(body.models)
    const rows: unknown = plan ? body.models : body.data
    if (!Array.isArray(rows)) throw new Error('Invalid OpenAI model catalog')
    const models: Model[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      if (!isObject(row) || plan && row.visibility !== 'list') continue
      const id = plan ? row.slug : row.id
      if (typeof id !== 'string' || !id || id.length > 256 || /[\s\x00-\x1f\x7f]/.test(id) || seen.has(id)) continue
      seen.add(id)
      const binding = 'openai/' + id
      const base = id.startsWith('ft:') ? id.split(':')[1]! : id
      if (!plan && /^text-embedding-(3-|ada-002$)/.test(base)) {
        const dimensions = base === 'text-embedding-ada-002' ? 1536 : 256
        const executor = new APIEmbedding({model: id, responseModel: id, embedding: {space: binding + '/' + dimensions,
          dimensions, normalization: 'l2', maxInputs: 16, maxInputBytes: 8192}}, access, send, log)
        models.push(new Model('openai', id, 'embedding', executor.binding(binding), {embedding: executor.embedding}))
      } else if (plan || !/(?:^|[-:])(audio|live|realtime|transcribe|tts|image|search-preview|embedding|moderation|instruct|deep-research)(?:[-:.]|$)/.test(base)
        && !/^(whisper|dall-e|sora|davinci|babbage|gpt-3\.5|text-|computer-use-preview)/.test(base)) {
        const efforts = Array.isArray(row.supported_reasoning_levels)
          ? orderEffortLevels(row.supported_reasoning_levels.flatMap(level =>
            isObject(level) && typeof level.effort === 'string' ? [level.effort] : []))
          : !plan ? openAIModelEfforts(base) : []
        const settings = {type: 'object', additionalProperties: false, properties: {
          max_output_tokens: {type: 'integer', minimum: 1}, ...(efforts.length && {effort: {enum: efforts}}),
        }}
        const budget = Number.isSafeInteger(row.max_output_tokens) && Number(row.max_output_tokens) > 0
          ? Math.min(Number(row.max_output_tokens), 1048576) : openAIModelMaxOutputTokens(base)
        const reportedContext = [row.context_window, row.max_context_tokens, row.input_token_limit]
          .find(value => Number.isSafeInteger(value) && Number(value) > 0)
        const contextTokens = reportedContext !== undefined ? Number(reportedContext) : openAIModelContextTokens(base)
        const executor = new OpenAIGeneration({model: id, responseModel: id, inputModalities: ['text', 'image', 'file'],
          requestBytes: 8388608, responseBytes: 8388608, maxOutputTokens: budget,
          defaults: {max_output_tokens: defaultOutputTokens(budget, contextTokens)}, settings,
          ...(contextTokens !== undefined && {contextTokens})}, access, send, log, row.prefer_websockets === true)
        models.push(new Model('openai', id, 'generation', executor.binding(binding), {preferred: plan && !models.some(model => model.kind === 'generation')}))
      }
    }
    return {models}
  },
}
