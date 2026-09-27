import type { Dialect, TextDecoder } from '../models/dialect.ts'
import { jsonTool } from '../models/json-values.ts'

const envelopes = [
  ['<think>', '</think>'], ['<mm:think>', '</mm:think>'],
] as const
const toolPrefixes = ['<function_calls>', '<tool_call>', ']<]minimax[>']
const prefixes = [...envelopes.flat(), ...toolPrefixes]

// Only response-leading protocol envelopes are recognized. Quotes, fences,
// prose and tool argument strings are data, not a second tool-call channel.
class MiniMaxText implements TextDecoder {
  #value = ''
  #buffer = ''
  #closing = ''
  #mode: 'prefix' | 'text' | 'tool' = 'prefix'
  #error: string | undefined

  get value(): string { return this.#value }
  get error(): string | undefined { return this.#error }

  write(fragment: string): string {
    if (this.#error) return ''
    if (this.#mode === 'text') return this.#emit(fragment)
    this.#buffer += fragment
    while (true) {
      if (this.#closing) {
        const end = this.#buffer.indexOf(this.#closing)
        if (end < 0) {
          this.#buffer = this.#buffer.slice(-this.#closing.length + 1)
          return ''
        }
        this.#buffer = this.#buffer.slice(end + this.#closing.length)
        this.#closing = ''
      }
      if (this.#mode === 'tool') {
        if (this.#buffer.includes(']<]minimax[>')) {
          this.#error = 'Model returned native tool markup as text instead of a tool call'
          this.#buffer = ''
        }
        return ''
      }
      const head = this.#buffer.trimStart()
      const opening = envelopes.find(([open]) => head.startsWith(open))
      if (opening) {
        this.#buffer = head.slice(opening[0].length)
        this.#closing = opening[1]
        continue
      }
      const closing = envelopes.find(([, close]) => head.startsWith(close))?.[1]
      if (closing) { this.#buffer = head.slice(closing.length); continue }
      if (toolPrefixes.some(prefix => head.startsWith(prefix))) { this.#mode = 'tool'; continue }
      if (prefixes.some(prefix => prefix.startsWith(head))) return ''
      this.#mode = 'text'
      const text = this.#buffer
      this.#buffer = ''
      return this.#emit(text)
    }
  }

  finish(): string {
    if (this.#closing) this.#error = 'Model returned an unfinished reasoning envelope'
    if (this.#error) { this.#buffer = ''; return '' }
    const text = this.#buffer
    this.#buffer = ''
    return this.#emit(text)
  }

  #emit(text: string): string { this.#value += text; return text }
}

export const minimaxDialect: Dialect = {
  tool: jsonTool,
  // On the evaluated M3 route response_format suppresses native tool calls.
  // Keep the final schema in instructions and validate it after tool use.
  output: (schema, tools) => tools ? undefined : schema,
  text: () => new MiniMaxText(),
}
