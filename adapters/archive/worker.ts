import {parentPort, workerData} from 'node:worker_threads'
import {Archive} from './archive.ts'
import {mediaFormat} from '../../utils/file-format.ts'
import {archiveLimits} from './contract.ts'
import type {ArchiveOperation, ArchiveResult} from './operation.ts'

const {bytes, mediaType, filename, operation} = workerData as {bytes: Uint8Array; mediaType: string; filename: string; operation: ArchiveOperation}
// A packaged document retains its declared document type. An explicit archive
// read opens the underlying container with the ordinary bounded decoder.
const container = operation.operation === 'read' && mediaFormat(mediaType, filename).container
const archive = new Archive(bytes, container || mediaType, filename)
try {
  const entries = await archive.entries()
  let result: Omit<ArchiveResult, 'diagnostics'>
  if (operation.operation === 'edit') {
    const edited = await archive.edit(operation.changes ?? [], operation.additions ?? [])
    result = {bytes: edited.bytes, document: {entries: edited.entries}}
  } else if (operation.index !== undefined) {
    const member = await archive.read(operation.index, operation.password)
    if ('password' in member) throw new Error('The ZIP member requires a valid passphrase.')
    result = {bytes: member.bytes, filename: member.name, document: {entry: entries[operation.index]!}}
  } else result = {document: {entries}}
  if (Buffer.byteLength(JSON.stringify(result.document)) > archiveLimits.resultBytes) throw new Error('The archive directory exceeds the result allowance.')
  await archive.close()
  parentPort!.postMessage({result})
} catch (error) {
  await archive.close().catch(() => {})
  parentPort!.postMessage({error: error instanceof Error ? error.message : String(error)})
} finally {parentPort!.close()}
