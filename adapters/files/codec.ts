import type {InvocationContext} from '../../runtime/control/executor.ts'
import {failure, type Outcome} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import type {ContractDefinition} from '../../runtime/linking/contract.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {FileManifest, FilePart} from '../../runtime/memory/file.ts'
import type {Reference} from '../../runtime/memory/reference.ts'
import type {Value} from '../../runtime/memory/value.ts'

type Files = Readonly<{
  read(file: Reference): Promise<{manifest: FileManifest; bytes: Uint8Array}>
  retain(bytes: Uint8Array, filename: string, mediaType: string): Promise<FilePart>
}>

// Finite codecs need complete operands within their vendor's combined memory
// allowance. Only actual result bytes request creation rights. Release waits
// for the worker's termination and any in-flight scoped publication.
export function fileCodec(id: string, contract: ContractDefinition, limits: Readonly<Record<string, number>> & {bytes: number},
  vendors: Readonly<Record<string, string>>,
  process: (input: Value, files: Files, ctx: InvocationContext) => Promise<Value>): readonly [string, BindingDefinition] {
  const requirement = new Content({kind: id}, 1024)
  const execute = async (ctx: InvocationContext): Promise<Outcome> => {
    let remaining = limits.bytes
    try {
      const value = await process(ctx.input, {
        async read(file) {
          const manifest = await ctx.content.open(file.$ref, ctx.signal)
          if (manifest.bytes > remaining) throw new Error('File operands exceed their combined byte allowance')
          remaining -= manifest.bytes
          const bytes = new Uint8Array(manifest.bytes)
          let offset = 0
          for await (const page of manifest.read(0, manifest.bytes, ctx.signal)) {
            bytes.set(page, offset)
            offset += page.length
          }
          if (offset !== manifest.bytes) throw new Error('Incomplete codec operand')
          return {manifest, bytes}
        },
        retain(bytes, filename, mediaType) {
          return ctx.content.retain((async function* () {yield bytes})(), {filename, mediaType, bytes: bytes.length}, ctx.signal)
        },
      }, ctx)
      return {status: 'completed', value}
    } catch (error) {
      ctx.signal.throwIfAborted()
      return {status: 'failed', value: failure(error)}
    }
  }
  return [requirement.ref, {id, ...contract, body: {kind: id, limits, vendors}, imports: {'content_retain': 'content_retain'},
    executor: {execute}}]
}
