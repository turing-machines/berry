import {createHash} from 'node:crypto'
import {constants, type BigIntStats} from 'node:fs'
import {lstat, open} from 'node:fs/promises'
import {valuePageBytes} from '../../runtime/memory/value.ts'
import type {FileReader} from '../../utils/file-reader.ts'
import {Refusal} from '../refusal.ts'

// Classify filesystem observations only. A failed mutation must retain its
// potentially uncertain outcome instead of becoming a certain refusal.
export function fileReadFailure(error: unknown): never {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') throw new Refusal('File or folder not found. It may have been moved or deleted.')
  if (code === 'EACCES' || code === 'EPERM') throw new Refusal('Permission denied for this file or folder.')
  throw error
}

export function fileIdentity(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

// Keep the descriptor and the named file tied to the same observation through
// the last read. The caller owns the reader until close or cancellation.
export async function openFile(target: string, signal: AbortSignal): Promise<FileReader & Readonly<{mode: number; block(offset: number, length: number, signal: AbortSignal): Promise<Buffer>}>> {
  signal.throwIfAborted()
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(fileReadFailure)
  let closing: Promise<void> | undefined
  const close = () => {signal.removeEventListener('abort', abort); return closing ??= handle.close()}
  const abort = () => {void close().catch(() => {})}
  try {
    const before = await handle.stat({bigint: true}), size = Number(before.size)
    if (!before.isFile() || !Number.isSafeInteger(size)) throw new Refusal('Expected a regular file with an addressable size')
    const identity = fileIdentity(before)
    let etag: string | undefined
    const checkOpen = () => {
      signal.throwIfAborted()
      if (closing) throw new Refusal('File changed during read')
    }
    const confirm = async () => {
      checkOpen()
      const [opened, named] = await Promise.all([handle.stat({bigint: true}), lstat(target, {bigint: true}).catch(fileReadFailure)])
      checkOpen()
      if (fileIdentity(opened) !== identity || fileIdentity(named) !== identity) throw new Refusal('File changed during read')
    }
    signal.addEventListener('abort', abort, {once: true})
    signal.throwIfAborted()
    const range = (offset: number, length: number) => {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > size)
        throw new Refusal('Invalid file range')
      return offset + length
    }
    const block = async (offset: number, length: number, cancellation: AbortSignal) => {
      cancellation.throwIfAborted()
      checkOpen()
      range(offset, length)
      if (length > valuePageBytes) throw new Refusal('File block exceeds capacity')
      const buffer = Buffer.allocUnsafeSlow(length)
      for (let at = 0; at < length;) {
        const {bytesRead} = await handle.read(buffer, at, length - at, offset + at)
        if (!bytesRead) throw new Refusal('File ended during read')
        at += bytesRead
        cancellation.throwIfAborted()
        checkOpen()
      }
      await confirm()
      cancellation.throwIfAborted()
      return buffer
    }
    return {size, mode: Number(before.mode) & 0o777, close, block,
      get etag() {return etag ??= '"fs:' + createHash('sha256').update(identity).digest('hex') + '"'},
      async *read(offset, length, cancellation) {
        cancellation.throwIfAborted()
        const end = range(offset, length)
        while (offset < end) {
          const buffer = await block(offset, Math.min(valuePageBytes, end - offset), cancellation)
          offset += buffer.length
          yield buffer
        }
        await confirm()
        cancellation.throwIfAborted()
      }}
  } catch (error) {await close(); throw error}
}
