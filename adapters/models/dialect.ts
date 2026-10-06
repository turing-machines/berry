import type { Schema } from '../../machine/control/tool-definition.ts'
import type { Json } from '../../machine/memory/value.ts'
import {isObject, hasKeys} from '../../utils/object.ts'

export type ToolCodec = Readonly<{ schema: Schema; decode(value: Json): Json }>

/** Preserve a root alternative schema inside a reversible object parameter. */
export function objectToolCodec(schema: Schema): ToolCodec {
  if (!['anyOf', 'oneOf', 'allOf', 'enum', 'const', 'not'].some(key => key in schema)) return {schema, decode: value => value}
  return {schema: {type: 'object', properties: {input: schema}, required: ['input'], additionalProperties: false},
    decode(value) {
      if (!isObject(value) || !hasKeys(value, ['input'])) throw new Error('This tool requires its complete declared argument under input, without additional envelope fields')
      return value.input!
    }}
}

export interface TextDecoder {
  readonly value: string
  readonly error: string | undefined
  // Set when the refused text was the model's own tool-call markup: a call the
  // serving route left unparsed. The adapter presents it as a refused call so
  // that the model reads a result instead of regenerating the same response.
  readonly markup?: Readonly<{name: string | null}> | undefined
  write(fragment: string): string
  finish(): string
}

export interface Dialect {
  tool(schema: Schema): ToolCodec
  text(): TextDecoder
}

class PlainText implements TextDecoder {
  #value = ''
  get value(): string { return this.#value }
  get error(): undefined { return undefined }
  write(fragment: string): string { this.#value += fragment; return fragment }
  finish(): string { return '' }
}

export const plainDialect: Dialect = {
  tool: schema => ({ schema, decode: value => value }),
  text: () => new PlainText(),
}
