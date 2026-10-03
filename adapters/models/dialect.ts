import type { Schema } from '../../machine/control/tool-definition.ts'
import type { Json } from '../../machine/memory/value.ts'

export type ToolCodec = Readonly<{ schema: Schema; decode(value: Json): Json }>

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
