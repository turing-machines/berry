import type {Binding} from '../../machine/control/step.ts'
import type {Tool} from '../../machine/control/tool.ts'
import {validateInput, type Schema} from '../../machine/control/tool-definition.ts'
import {address, byteDigest, type Json} from '../../machine/memory/value.ts'
import {fileBytes, fileLimits, readFile, retainFile} from '../../machine/files.ts'
import {Workspace, Refusal, workspacePath} from './workspace.ts'
import {decodeUtf8} from '../../utils/utf8.ts'

const file: Schema = {type: 'object', properties: {$ref: {type: 'string'}}, required: ['$ref'], additionalProperties: false,
  description: 'Explicit retained file reference received from its owner or the caller. A bare address string grants no read access.'}

export function retainedFileTools(installation: string, workspace: Workspace, retain: (value: Json) => Promise<string>): readonly Binding[] {
  const definitions = [
    {name: `${installation}.retain`, description: 'Retain a regular workspace file, up to 8 GiB, as immutable Content in bounded chunks. Returns an explicit file reference and metadata, never the file bytes. Refuses changed or incomplete capture. MIME type describes bytes and does not convert them.',
      input: {type: 'object', properties: {path: workspacePath, mediaType: {type: 'string'}, filename: {type: 'string'}}, required: ['path', 'mediaType', 'filename'], additionalProperties: false}, output: {type: 'object'}},
    {name: `${installation}.read`, description: 'Read an explicitly supplied retained file as UTF-8, hexadecimal or base64. Returns file metadata and a bounded range with digest, completeness and next byte offset. Defaults: encoding utf8, offset 0, length 4096, clipped at EOF. Length 0 reads metadata only. UTF-8/hex are limited to 64 KiB, base64 to 1 MiB. Invalid UTF-8 is refused; use hex or base64 for binary data. Does not parse document formats, fetch URLs, write files or search shared History.',
      input: {type: 'object', properties: {file, encoding: {type: 'string', enum: ['utf8', 'hex', 'base64']}, offset: {type: 'integer', minimum: 0},
        length: {type: 'integer', minimum: 0, maximum: fileLimits.chunkBytes}}, required: ['file'], additionalProperties: false}, output: {type: 'object'}},
    {name: `${installation}.export`, description: 'Stream an explicitly supplied retained file into the workspace and verify its complete size and digest before publication. Omit version only for an absent destination; missing parent directories are created. Replacing a file requires its exact current sha256 version, as a read, write or retain of that file reports. Refuses incomplete data, stale versions and content outside the call operands.',
      input: {type: 'object', properties: {file, path: workspacePath, version: {type: 'string'}}, required: ['file', 'path'], additionalProperties: false}, output: {type: 'object'}},
  ] as const
  return definitions.map(definition => {
    const execute: Tool['execute'] = async (args, call) => {
      validateInput(definition, args)
      const input = args as {path: string; mediaType: string; filename: string; file: {$ref: string}; version?: string;
        encoding?: 'utf8' | 'hex' | 'base64'; offset?: number; length?: number}
      call.signal.throwIfAborted()
      try {
        if (definition.name === `${installation}.retain`) {
          const {file, manifest: {chunks: _, type: __, format: ___, ...metadata}} = await retainFile(retain,
            workspace.stream(input.path, fileLimits.bytes, call.signal), input, call.signal)
          return {isError: false, content: {file, ...metadata}}
        }
        if (!call.memory) throw new Refusal('Retained file access requires captured call operands')
        const manifest = readFile(await call.memory.get(input.file.$ref))
        if (definition.name === `${installation}.export`) return {isError: false,
          content: await workspace.restoreFile(input.path, fileBytes(call.memory, manifest, 0, manifest.bytes, call.signal), manifest, call.signal, input.version)}
        const offset = input.offset ?? 0, encoding = input.encoding ?? 'utf8', requested = input.length ?? 4096
        if (offset > manifest.bytes) throw new Refusal('Offset exceeds the retained file size')
        if (encoding !== 'base64' && requested > 65536) throw new Refusal('UTF-8 and hexadecimal reads are limited to 65536 bytes')
        const length = Math.min(requested, manifest.bytes - offset)
        const bytes = Buffer.concat(await Array.fromAsync(fileBytes(call.memory, manifest, offset, length, call.signal)))
        let data: string
        try {data = encoding === 'utf8' ? decodeUtf8(bytes) : bytes.toString(encoding)}
        catch {throw new Refusal('Selected bytes are not complete UTF-8. Read on character boundaries or use hex/base64; no text was substituted.')}
        const {chunks: _, type: __, format: ___, ...metadata} = manifest
        const hash = byteDigest(); hash.update(bytes)
        return {isError: false, content: {...metadata, range: {offset, bytes: length, sha256: hash.finish(),
          complete: offset === 0 && length === manifest.bytes, next: offset + length < manifest.bytes ? offset + length : null}, encoding, data}}
      } catch (error) {
        if (error instanceof Refusal) return {isError: true, content: {error: error.message}}
        throw error
      }
    }
    return {id: definition.name, version: address({workspace: workspace.version, files: fileLimits, definition}),
      tool: {definition, execute, ...(definition.name === `${installation}.read` ? {recover: execute} : {})}}
  })
}
