import {workerOperation} from '../process/worker.ts'
import {archiveLimits, type ArchiveChange, type ArchiveAddition} from './contract.ts'
import type {Value} from '../../runtime/memory/value.ts'

export type ArchiveOperation = Readonly<{operation: 'read'; index?: number; password?: string}>
  | Readonly<{operation: 'edit'; changes?: readonly ArchiveChange[]; additions?: readonly ArchiveAddition[]}>
export type ArchiveResult = Readonly<{document: Value; bytes?: Uint8Array; filename?: string; diagnostics: string}>

export function archiveOperation(bytes: Uint8Array, mediaType: string, filename: string, operation: ArchiveOperation,
  signal: AbortSignal): Promise<ArchiveResult> {
  return workerOperation<Omit<ArchiveResult, 'diagnostics'>>(import.meta.url.endsWith('.ts') ? new URL('./worker.ts', import.meta.url) : new URL('./worker.js', import.meta.url),
    {bytes, mediaType, filename, operation}, {milliseconds: archiveLimits.milliseconds, memoryMiB: 256}, signal)
}
