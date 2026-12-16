import {resultObject} from '../../runtime/linking/contract.ts'
import {createHash} from 'node:crypto'
import {Content} from '../../runtime/memory/content.ts'
import {referenceSchema, type Reference} from '../../runtime/memory/reference.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {failure} from '../../runtime/control/outcome.ts'
import {valuePageBytes} from '../../runtime/memory/value.ts'
import {createUtf8Decoder, decodeUtf8} from '../../utils/utf8.ts'

const requirement = new Content({kind: 'files.read'}, 1024)
type RangeInput = Readonly<{file: Reference; encoding?: 'utf8' | 'hex' | 'base64'; offset?: number; length?: number}>

// Reading an admitted attachment needs no filesystem, directory selection or
// authority to create content. Only the bounded requested range enters a Value.
const binding: BindingDefinition = {
  id: 'files.read', body: requirement.value,
  description: 'Read up to 1 MiB from the supplied file. Continue at range.next. Use length 0 for metadata, utf8 for text, hex or base64 for bytes.',
  input: {type: 'object', required: ['file'], additionalProperties: false, properties: {file: referenceSchema,
    encoding: {enum: ['utf8', 'hex', 'base64']}, offset: {type: 'integer', minimum: 0},
    length: {type: 'integer', minimum: 0, maximum: valuePageBytes}}},
  output: resultObject({filename: {type: 'string'}, mediaType: {type: 'string'}, bytes: {type: 'integer'}, sha256: {type: 'string'},
    encoding: {enum: ['utf8', 'hex', 'base64']}, data: {type: 'string'}, range: resultObject({offset: {type: 'integer'}, bytes: {type: 'integer'}, sha256: {type: 'string'}, complete: {type: 'boolean'}, next: {type: ['integer', 'null']}})}),
  executor: {async execute(ctx) {
    try {
      const {file, encoding = 'utf8', offset = 0, length} = ctx.input as RangeInput
      const source = await ctx.content.open(file.$ref, ctx.signal)
      if (offset > source.bytes) throw new Error('Offset exceeds the retained file size')
      const count = Math.min(length ?? valuePageBytes, source.bytes - offset)
      // An explicit range is exact. A default text page ends before a split
      // code point so that next is the start of a readable continuation.
      const page = Buffer.concat(await Array.fromAsync(source.read(offset, count, ctx.signal)))
      if (page.length !== count) throw new Error('Incomplete retained file range')
      const partial = length === undefined && encoding === 'utf8' && offset + count < source.bytes
      const data = partial ? createUtf8Decoder().decode(page, {stream: true})
        : encoding === 'utf8' ? decodeUtf8(page) : page.toString(encoding)
      const bytes = partial ? page.subarray(0, Buffer.byteLength(data)) : page
      const end = offset + bytes.length
      return {status: 'completed', value: {filename: source.filename, mediaType: source.mediaType,
        bytes: source.bytes, sha256: source.sha256, encoding,
        data,
        range: {offset, bytes: bytes.length, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
          complete: offset === 0 && end === source.bytes, next: end === source.bytes ? null : end}}}
    } catch (error) {return {status: 'failed', value: failure(error)}}
  }},
}

export const fileRead = [requirement.ref, binding] as const
