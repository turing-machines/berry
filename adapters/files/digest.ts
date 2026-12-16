import {createHash} from 'node:crypto'
import {closeSync, openSync, readSync} from 'node:fs'

let buffer: Buffer | undefined

export function contentDigest(path: string): string {
  const bytes = buffer ??= Buffer.allocUnsafe(1024 * 1024)
  const digest = createHash('sha256'), fd = openSync(path, 'r')
  try {for (;;) {const n = readSync(fd, bytes); if (!n) break; digest.update(bytes.subarray(0, n))}}
  finally {closeSync(fd)}
  return digest.digest('hex')
}
