import type {Binding} from '../../machine/control/step.ts'
import type {Tool} from '../../machine/control/tool.ts'
import {validateInput, type Schema} from '../../machine/control/tool-definition.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {fileBytes, fileLimits, readFile, retainFile} from '../../machine/files.ts'
import {Workspace, Refusal, workspacePath} from './workspace.ts'

const file: Schema = {type: 'object', properties: {$ref: {type: 'string'}}, required: ['$ref'], additionalProperties: false,
  description: 'Explicit retained file reference received from retain_file or from the caller. A bare address string grants no read access.'}

export function retainedFileTools(workspace: Workspace, retain: (value: Json) => Promise<string>): readonly Binding[] {
  const version = address({workspace: workspace.version, files: fileLimits})
  const definitions = [
    {name: 'retain_file', description: 'Retain a regular workspace file, up to 8 GiB, as immutable Content in bounded chunks. Returns an explicit file reference and metadata, never the file bytes. Refuses changed or incomplete capture. Pass the reference to read_file or export_file. MIME type describes bytes and does not convert them.',
      input: {type: 'object', properties: {path: workspacePath, mediaType: {type: 'string'}, filename: {type: 'string'}}, required: ['path', 'mediaType', 'filename'], additionalProperties: false}, output: {type: 'object'}},
    {name: 'read_file', description: 'Read metadata and a bounded byte range from an explicitly supplied retained file reference. Length defaults to zero (metadata only), maximum 1 MiB. Returns base64 bytes; use export_file for processing large files. Does not fetch URLs or search shared History.',
      input: {type: 'object', properties: {file, offset: {type: 'integer', minimum: 0}, length: {type: 'integer', minimum: 0, maximum: fileLimits.chunkBytes}}, required: ['file'], additionalProperties: false}, output: {type: 'object'}},
    {name: 'export_file', description: 'Stream an explicitly supplied retained file to an absent workspace path whose parent exists. Verify the complete size and digest before publishing. Refuses replacement, incomplete data and content outside the call operands.',
      input: {type: 'object', properties: {file, path: workspacePath}, required: ['file', 'path'], additionalProperties: false}, output: {type: 'object'}},
  ] as const
  return definitions.map(definition => {
    const execute: Tool['execute'] = async (args, call) => {
      validateInput(definition, args)
      const input = args as {path: string; mediaType: string; filename: string; file: {$ref: string}; offset?: number; length?: number}
      call.signal.throwIfAborted()
      try {
        if (definition.name === 'retain_file') {
          const {file, manifest: {chunks: _, type: __, format: ___, ...metadata}} = await retainFile(retain,
            workspace.stream(input.path, fileLimits.bytes, call.signal), input, call.signal)
          return {isError: false, content: {file, ...metadata}}
        }
        if (!call.memory) throw new Refusal('Retained file access requires captured call operands')
        const manifest = readFile(await call.memory.get(input.file.$ref))
        if (definition.name === 'export_file') return {isError: false,
          content: await workspace.restoreFile(input.path, fileBytes(call.memory, manifest, 0, manifest.bytes, call.signal), manifest, call.signal)}
        const {chunks: _, type: __, format: ___, ...metadata} = manifest
        const offset = input.offset ?? 0, length = input.length ?? 0
        const chunks = await Array.fromAsync(fileBytes(call.memory, manifest, offset, length, call.signal))
        return {isError: false, content: {...metadata, offset, length, base64: Buffer.concat(chunks).toString('base64')}}
      } catch (error) {
        if (error instanceof Refusal) return {isError: true, content: {error: error.message}}
        throw error
      }
    }
    return {id: definition.name, version, tool: {definition, execute, ...(definition.name === 'read_file' ? {recover: execute} : {})}}
  })
}
