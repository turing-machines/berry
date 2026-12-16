import {execFile} from 'node:child_process'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {decodeUtf8} from '../../utils/utf8.ts'

// The libproc helper a host builds for, and ships with, each Mac architecture.
export const macProcessObserver = (host: string, arch: string = process.arch): string => join(host, 'adapters/computer/runtime', 'darwin-' + arch, 'process-observation')

// Darwin ps renders command paths through strvis(VIS_NOSLASH), which can lose
// the distinction between Unicode bytes and literal M-/control spellings. Read
// the bounded libproc helper's NUL-framed raw UTF-8 instead; never unescape ps.
export function readMacProcesses(output: Uint8Array): ReadonlyMap<number, string> {
  if (output.byteLength > 8 * 1024 * 1024) throw new Error('macOS process observation exceeds its bound')
  const fields = decodeUtf8(output).split('\0')
  if (fields.shift() !== 'berry-macos-processes-v1' || fields.pop() !== '' || !fields.length || fields.length % 2 || fields.length / 2 >= 65536)
    throw new Error('Invalid or incomplete native macOS process observation')
  const result = new Map<number, string>()
  for (let index = 0; index < fields.length; index += 2) {
    const pid = fields[index]!, path = fields[index + 1]!
    if (!/^[1-9]\d{0,9}$/.test(pid) || Number(pid) > 2147483647 || result.has(Number(pid))
      || path && !path.startsWith('/') || Buffer.byteLength(path) >= 4096)
      throw new Error('Invalid native macOS process entry')
    result.set(Number(pid), path)
  }
  return result
}

export async function observeMacProcesses(helper: string, signal?: AbortSignal, timeout = 4000): Promise<ReadonlyMap<number, string>> {
  if (process.platform !== 'darwin') throw new Error('Native macOS process observation requires a Mac')
  const {stdout} = await promisify(execFile)(helper, [], {encoding: null, timeout, maxBuffer: 8 * 1024 * 1024,
    env: {PATH: '/usr/bin:/bin:/usr/sbin:/sbin'}, ...(signal ? {signal} : {})})
  const table = readMacProcesses(stdout)
  if (!table.has(process.pid)) throw new Error('The caller is absent from the native macOS process snapshot')
  return table
}
