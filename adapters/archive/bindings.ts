import {filePartFields} from '../../runtime/memory/file.ts'
import {resultObject} from '../../runtime/linking/contract.ts'
import manifest from './package.json' with {type: 'json'}
import {fileCodec} from '../files/codec.ts'
import type {ContractDefinition, Schema} from '../../runtime/linking/contract.ts'
import {referenceSchema, type Reference} from '../../runtime/memory/reference.ts'
import {fileName, fileFormat, mediaFormat} from '../../utils/file-format.ts'
import {archiveOperation, type ArchiveOperation} from './operation.ts'
import {archiveLimits, type ArchiveChange, type ArchiveAddition} from './contract.ts'

const file = {...referenceSchema, description: 'An explicitly supplied retained file operand.'}
const index: Schema = {type: 'integer', minimum: 0, description: 'Zero-based entry ordinal returned by archive.read for this exact retained archive. Names need not be unique.'}
const definitions: Readonly<Record<ArchiveOperation['operation'], ContractDefinition>> = {
  read: {description: 'List a retained ZIP, TAR, 7z, RAR, gzip, bzip2, xz or Zstandard archive through the same vendor reader as the dock. Supply index to retain one regular member, without extracting paths or following links. Compressed streams expose one member; read a nested TAR separately. Password supports ZIP members; encrypted 7z/RAR are unsupported. Retained sources stay immutable. Encoded input and each decoded member are limited to 64 MiB.',
    input: {type: 'object', properties: {file, index, password: {type: 'string', description: 'Optional ZIP member passphrase. It is an ordinary captured Tool argument.'}},
      required: ['file'], dependentRequired: {password: ['index']}, additionalProperties: false}, output: resultObject({source: referenceSchema, document: {type: 'object'}, file: referenceSchema}, ['source', 'document'])},
  edit: {description: 'Replace, rename, remove or add members of a retained archive using vendor encoders. Changes name source ordinals; additions and replacements supply retained file operands. ZIP preserves unchanged compressed/encrypted data and native entry metadata, but duplicate names, centrally signed ZIPs and encrypted member replacements are unsupported. TAR preserves supported header metadata and duplicate ordinal identity; sparse and zero-permission TAR entries cannot be preserved. 7z is re-encoded; RAR writing is unsupported. gzip/bzip2/xz/Zstandard accept only replacement of their one member and rebuild compression metadata. Output entry order may differ; read the returned directory before further editing. Original bytes remain immutable. Publish the result with files_export and the observed destination version. This does not write paths, execute content or claim preservation of application-level signatures. Encoded input/output and supplied or re-encoded content are bounded to 64 MiB.',
    input: {type: 'object', properties: {file, filename: {type: 'string', description: 'Filename for the retained archive result, not a filesystem destination.'},
      changes: {type: 'array', minItems: 1, maxItems: archiveLimits.entries, items: {type: 'object', properties: {
        index, name: {type: 'string', description: 'Replacement member name; renaming a directory does not rename its descendants.'}, file,
        remove: {type: 'boolean', enum: [true], description: 'Remove this entry; cannot be combined with file or name.'},
      }, required: ['index'], if: {required: ['remove']}, then: {maxProperties: 2}, else: {minProperties: 2}, additionalProperties: false}},
      additions: {type: 'array', minItems: 1, maxItems: archiveLimits.entries, items: {type: 'object', properties: {name: {type: 'string'}, file}, required: ['name', 'file'], additionalProperties: false}},
    }, required: ['file', 'filename'], anyOf: [{required: ['changes']}, {required: ['additions']}], additionalProperties: false}, output: resultObject({...filePartFields, source: referenceSchema, document: {type: 'object'}})},
}
type Input = Readonly<{file: Reference; filename?: string; index?: number; password?: string;
  changes?: readonly Readonly<{index: number; name?: string; file?: Reference; remove?: true}>[];
  additions?: readonly Readonly<{name: string; file: Reference}>[]}>

// The worker parses and edits bytes. Paths in its directory are member
// metadata and never select the host's filesystem.
export function archiveBindings() {
  return new Map((['read', 'edit'] as const).map(operation =>
    fileCodec('archive.' + operation, definitions[operation], archiveLimits, manifest.dependencies, async (args, files, ctx) => {
      const input = args as Input, source = await files.read(input.file)
      const changes: ArchiveChange[] = [], additions: ArchiveAddition[] = []
      for (const {file, ...change} of input.changes ?? []) changes.push({...change, ...(file && {bytes: (await files.read(file)).bytes})})
      for (const addition of input.additions ?? []) additions.push({name: addition.name, bytes: (await files.read(addition.file)).bytes})
      const options: ArchiveOperation = operation === 'edit' ? {operation, changes, additions} : {operation,
        ...(input.index !== undefined && {index: input.index}), ...(input.password !== undefined && {password: input.password})}
      const result = await archiveOperation(source.bytes, source.manifest.mediaType, source.manifest.filename, options, ctx.signal)
      const value = {document: result.document, diagnostics: result.diagnostics, source: input.file}
      if (!result.bytes) return value
      const filename = operation === 'edit' ? input.filename! : fileName(result.filename ?? source.manifest.filename)
      const mediaType = operation === 'edit' ? mediaFormat(source.manifest.mediaType, source.manifest.filename).mediaTypes[0]!
        : fileFormat(filename)?.mediaTypes[0] ?? 'application/octet-stream'
      const part = await files.retain(result.bytes, filename, mediaType)
      return {...value, ...part, sha256: (await ctx.content.open(part.file.$ref, ctx.signal)).sha256}
    })))
}
