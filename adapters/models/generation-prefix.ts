import {createHash} from 'node:crypto'
import {Content} from '../../runtime/memory/content.ts'
import type {GenerationInput} from '../../runtime/models/generation.ts'
import type {ModelFunctions} from './model-functions.ts'
import {RequestSizeError} from './generation-contract.ts'
import {captureEncoded, checkValueBytes, type Value} from '../../runtime/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

// Each native turn authenticates the exact canonical request that preceded it.
// Only messages grow during replay. Keep the digest open inside that array,
// closing a copy for each check so earlier media is encoded and hashed once.
export class GenerationPrefix<T = Value> {
  static cacheKey(session: string, model: string) {
    return new Content([session, model], 1024).ref.slice(7, 39)
  }

  readonly #hash = createHash('sha256')
  readonly #suffix: string
  readonly #messages: T[] = []
  readonly #limit: number
  #bytes: number

  constructor(input: GenerationInput, functions: ModelFunctions<boolean>, limit: number, instructions?: string) {
    this.#limit = limit
    // Canonical key order is config, optional instructions, messages, output, tools.
    let head, tail
    try {
      head = captureEncoded({config: input.config, ...(instructions !== undefined && {instructions}), messages: []}, limit)
      tail = captureEncoded({output: input.output, tools: [...functions.declarations]}, limit)
      // Joining two objects replaces the adjacent braces with a comma.
      this.#bytes = head.bytes + tail.bytes - 1
      checkValueBytes(this.#bytes, limit)
    } catch (error) {RequestSizeError.fixed(error, limit)}
    this.#hash.update(head.text.slice(0, -2))
    this.#suffix = '],' + tail.text.slice(1)
  }

  push(...messages: T[]): void {
    if (!messages.length) return
    // Capture at the original nesting depth. Only the array contents join the hash.
    const wrapper = '{"messages":['
    const frame = wrapper.length + 2
    const separator = this.#messages.length ? ',' : ''
    let delta
    try {delta = captureEncoded({messages}, this.#limit - this.#bytes + frame - separator.length)}
    catch (error) {
      // The first push contains the task. Only subsequent frames can be
      // removed by summarizing past exchanges.
      if (!this.#messages.length) RequestSizeError.fixed(error, this.#limit)
      throw error
    }
    this.#messages.push(...(delta.value as {messages: T[]}).messages)
    this.#bytes += delta.bytes - frame + separator.length
    this.#hash.update(separator).update(delta.text.slice(wrapper.length, -2))
  }

  #digest(): string {
    return 'sha256:' + this.#hash.copy().update(this.#suffix).digest('hex')
  }

  verify(state: Value, binding: string, payloadKey: 'content' | 'message'): Value {
    if (!isObject(state) || !hasKeys(state, ['binding', 'prefix', payloadKey]) || state.binding !== binding || state.prefix !== this.#digest()) {
      throw new Error('Foreign or edited provider state')
    }
    return state[payloadKey]!
  }

  finish() {
    Object.freeze(this.#messages)
    return {messages: this.#messages, prefix: this.#digest()}
  }
}
