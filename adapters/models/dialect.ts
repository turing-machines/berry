import type { Schema } from '../../machine/control/tool-definition.ts'
import type { Json } from '../../machine/memory/value.ts'

export type ToolCodec = Readonly<{ schema: Schema; decode(value: Json): Json }>

export interface TextDecoder {
  readonly value: string
  readonly error: string | undefined
  write(fragment: string): string
  finish(): string
}

export interface Dialect {
  tool(schema: Schema): ToolCodec
  output(schema: Schema, tools: boolean): Schema | undefined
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
  output: schema => schema,
  text: () => new PlainText(),
}
