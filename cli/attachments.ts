import {basename} from 'node:path'
import {fileUploadBody} from '../adapters/files/upload.ts'
import {argumentValue, UsageError} from './arguments.ts'
import {isObject} from '../utils/object.ts'
import {uploadMetadata, type FileUpload} from '../sdk/client/api.ts'

export async function fileUploads(options: ReadonlyMap<string, string>, signal: AbortSignal): Promise<FileUpload[]> {
  const selected = await argumentValue(options, '--files', signal)
  if (selected === undefined) return []
  if (!Array.isArray(selected) || !selected.length) throw new UsageError('--files requires a nonempty array of file selections')
  return Promise.all(selected.map(async item => {
    if (!isObject(item) || typeof item.path !== 'string' || !item.path || typeof item.at !== 'string'
      || item.mediaType !== undefined && typeof item.mediaType !== 'string' || item.sha256 !== undefined && typeof item.sha256 !== 'string')
      throw new UsageError('Each file selection requires a path and an input JSON pointer (at)')
    return {at: item.at, filename: basename(item.path), ...await fileUploadBody(item.path, item.mediaType ?? 'application/octet-stream'),
      ...(typeof item.sha256 === 'string' && {sha256: item.sha256})}
  }))
}

// Opening the stream is deferred until the engine starts consuming the file.
export function localAttachment(file: FileUpload) {
  async function* source() {yield* file.body.stream()}
  return {...uploadMetadata(file), source: source()}
}
