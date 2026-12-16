import {boundedResponse} from '../../http/bounded-response.ts'
import {orderEffortLevels} from '../../../runtime/models/effort.ts'
import {isObject} from '../../../utils/object.ts'
import {Model, defaultOutputTokens, type ModelSupplier} from '../model.ts'
import {AnthropicGeneration} from './generation.ts'

export const anthropic: ModelSupplier = {
  id: 'anthropic', key: 'ANTHROPIC_API_KEY', keyUrl: 'https://platform.claude.com/keys/api-keys',
  async discover(access, signal, log, send = fetch) {
    const response = await send('https://api.anthropic.com/v1/models?limit=100', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      redirect: 'error',
      headers: {'x-api-key': await access.key(signal), 'anthropic-version': '2023-06-01', accept: 'application/json'},
    })
    if (!response.ok) {await response.body?.cancel(); throw new Error('Anthropic refused model discovery (HTTP ' + response.status + ')')}
    const body = await boundedResponse(response, 4194304, 'Anthropic catalog exceeds capacity').json()
    if (!isObject(body) || !Array.isArray(body.data)) throw new Error('Invalid Anthropic model catalog')
    const models: Model[] = []
    const seen = new Set<string>()
    for (const row of body.data) {
      if (!isObject(row) || row.lifecycle === 'deprecated') continue
      const id = row.id
      if (typeof id !== 'string' || !id || id.length > 256 || /[\s\x00-\x1f\x7f]/.test(id) || seen.has(id)) continue
      seen.add(id)
      const cap = isObject(row.capabilities) ? row.capabilities : undefined
      const inputModalities: string[] = ['text']
      if (!cap || !isObject(cap.image_input) || cap.image_input.supported !== false) inputModalities.push('image')
      if (!cap || !isObject(cap.pdf_input) || cap.pdf_input.supported !== false) inputModalities.push('file')
      const effortCap = cap && isObject(cap.effort) && cap.effort.supported === true ? cap.effort : undefined
      const efforts = effortCap ? orderEffortLevels(Object.entries(effortCap).flatMap(([k, v]) =>
        k !== 'supported' && isObject(v) && v.supported === true ? [k] : [])) : []
      const maxOutputTokens = Number.isSafeInteger(row.max_tokens) && Number(row.max_tokens) > 0 ? Math.min(Number(row.max_tokens), 1048576) : 64000
      const contextTokens = Number.isSafeInteger(row.max_input_tokens) && Number(row.max_input_tokens) > 0 ? Number(row.max_input_tokens) : 200000
      const settings = {
        type: 'object',
        additionalProperties: false,
        properties: {
          max_output_tokens: {type: 'integer', minimum: 1, maximum: maxOutputTokens},
          temperature: {type: 'number', minimum: 0, maximum: 1},
          ...(efforts.length && {effort: {enum: efforts}}),
        },
      }
      const executor = new AnthropicGeneration({
        model: id, responseModel: id, inputModalities, requestBytes: 8388608, responseBytes: 8388608,
        maxOutputTokens, contextTokens, defaults: {max_output_tokens: defaultOutputTokens(maxOutputTokens, contextTokens)}, settings,
      }, access, send, log)
      models.push(new Model('anthropic', id, 'generation', executor.binding('anthropic/' + id), {preferred: !models.length}))
    }
    return {models}
  },
}
