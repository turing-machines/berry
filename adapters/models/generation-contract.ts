import {Contract, type Schema} from '../../runtime/linking/contract.ts'
import {InvalidCallInput} from '../../runtime/linking/invalid-call-input.ts'
import {FileRefusal} from '../../runtime/memory/file.ts'
import {ValueBytesExceeded, type Value} from '../../runtime/memory/value.ts'
import {generation, type GenerationInput} from '../../runtime/models/generation.ts'
import {requestBytesExceeded} from '../../runtime/models/generation-result.ts'
import {contextTokensSchema} from '../../runtime/models/usage.ts'
import {isObject} from '../../utils/object.ts'
import {documentValidator} from '../../utils/schema-document.ts'
import {logError, type Logger} from '../../utils/log.ts'
import {MediaRepresentationError} from './media-representation-error.ts'

export type GenerationConfiguration = Readonly<{model: string; responseModel: string; access: string; inputModalities: readonly string[];
  defaults?: Readonly<Record<string, Value>>; contextTokens?: number; maxOutputTokens: number; requestBytes: number; responseBytes: number; settings: Schema}>

// Only the provider encoder knows the size of the selected wire request.
// fixedBytes is a lower bound that removing earlier turns cannot change.
export class RequestSizeError extends ValueBytesExceeded {
  readonly size: Readonly<{limitBytes: number; attachments?: number} & ({requestBytes: number; fixedBytes?: number} | {fixedBytes: number})>

  static fixed(error: unknown, limitBytes: number): never {
    if (!(error instanceof ValueBytesExceeded)) throw error
    throw new RequestSizeError({limitBytes, fixedBytes: limitBytes + error.excess})
  }

  constructor(size: RequestSizeError['size']) {
    const bytes = 'requestBytes' in size ? size.requestBytes : size.fixedBytes
    super(bytes, size.limitBytes)
    this.message = `The model request needs ${'requestBytes' in size ? '' : 'at least '}${bytes} bytes and the configured limit is ${size.limitBytes} bytes.`
    this.size = size
  }
}

// The host supplies a captured selection. A call can override individual
// defaults only within both its advertised settings and the provider protocol.
export class GenerationContract extends Contract {
  readonly #defaults: GenerationConfiguration['defaults']

  static refused(error: unknown, log?: Logger, limit?: number) {
    if (error instanceof FileRefusal) {
      log?.emit('warn', 'generation.refused', {outcome: 'failed', reason: error.reason})
      return {status: 'failed' as const, value: {error: error.reason, message: error.message}}
    }
    if (error instanceof ValueBytesExceeded) {
      const size = error instanceof RequestSizeError ? error.size : undefined
      const limitBytes = size?.limitBytes ?? limit
      log?.emit('warn', 'generation.refused', {...logError(error), outcome: 'failed', reason: 'request_bytes',
        bytes: size && 'requestBytes' in size ? size.requestBytes : size?.fixedBytes, capacity: limitBytes, count: size?.attachments})
      const message = size ? error.message + (size.fixedBytes && size.fixedBytes > size.limitBytes
        ? ' The required input alone exceeds the limit. Summarizing history cannot help.' : '')
        : limitBytes ? `The model request exceeds the configured limit of ${limitBytes} bytes.` : requestBytesExceeded.message
      return {status: 'failed' as const, value: {error: requestBytesExceeded.error, ...(limitBytes && {limitBytes}), ...size,
        message: message + (limitBytes ? ' Reduce the input or pass file references and request individual attachments.' : '')}}
    }
    const media = error instanceof MediaRepresentationError
    log?.emit('warn', 'generation.refused', {...logError(error), outcome: 'failed', reason: media ? 'media_representation' : 'invalid_input'})
    const message = media || error instanceof InvalidCallInput ? error.message : 'Generation input, binding or provider state is invalid'
    return {status: 'failed' as const, value: {error: message}}
  }

  static selection(responseBytes: number, properties: Readonly<Record<string, Schema>> & {inputModalities: Schema},
    required: readonly string[] = []): Contract {
    return new Contract({input: {type: 'object', additionalProperties: false,
      required: ['model', 'responseModel', 'access', 'inputModalities', 'maxOutputTokens', 'requestBytes', 'responseBytes', 'settings', ...required],
      properties: {model: {type: 'string', minLength: 1}, responseModel: {type: 'string', minLength: 1}, access: {type: 'string', minLength: 1},
        defaults: {type: 'object'}, settings: {type: 'object'}, contextTokens: contextTokensSchema,
        maxOutputTokens: {type: 'integer', minimum: 1, maximum: 1048576}, requestBytes: {type: 'integer', minimum: 1024, maximum: 67108864},
        responseBytes: {type: 'integer', minimum: 1024, maximum: responseBytes}, ...properties},
    }}, 8192)
  }

  constructor(selected: GenerationConfiguration, parameters: Readonly<Record<string, Schema>>, bytes: number) {
    const protocol = {type: 'object', additionalProperties: false, properties: {...parameters,
      max_output_tokens: {type: 'integer', minimum: 1, maximum: selected.maxOutputTokens}}}
    const config = {allOf: [selected.settings, protocol]}
    super({...generation, input: {...generation.input, properties: {
      ...generation.input!.properties as Readonly<Record<string, Value>>, config,
    }}}, bytes)
    this.#defaults = selected.defaults
    if (selected.defaults) {
      // An admitted empty config must work with defaults alone. When the
      // catalog requires caller input, its cross-field rules apply to the
      // completed request. Wire limits always apply to the supplied defaults.
      const catalog = documentValidator(JSON.stringify(selected.settings), true)
      Contract.inputValidator(catalog({}) === null ? config : protocol)(selected.defaults)
    }
  }

  request(value: Value): GenerationInput {
    const input = value as GenerationInput
    const effective = this.#defaults && isObject(input?.config) ? {...input, config: {...this.#defaults, ...input.config}} : input
    this.input(effective)
    return effective
  }
}
