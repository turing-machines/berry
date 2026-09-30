import {open} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {bundleLimits} from '../../machine/memory/bundle.ts'

export function verifyPackageBytes(bytes: Uint8Array, integrity?: string): void {
  if (bytes.byteLength > bundleLimits.bytes) throw new Error('Package byte limit exceeded')
  if (integrity === undefined) return
  if (!/^sha256:[0-9a-f]{64}$/.test(integrity)) throw new Error('Package integrity must be sha256:<64 lowercase hex digits>')
  if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== integrity) throw new Error('Package integrity mismatch')
}

// Acquisition only supplies bytes. It does not admit content, run install hooks,
// resolve release labels or make a statement about publisher authenticity.
export async function readPackageSource(source: string, signal: AbortSignal, network: typeof fetch = fetch): Promise<Uint8Array> {
  signal.throwIfAborted()
  if (/^https?:/i.test(source)) {
    let url = new URL(source)
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Package URL must use HTTPS without credentials or fragment')
      const response = await network(url, {signal, redirect: 'manual'})
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel()
        const next = response.headers.get('location')
        if (!next) throw new Error('Package redirect has no location')
        url = new URL(next, url)
        continue
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new Error(`Package download failed with HTTP ${response.status}`)
      }
      const reader = response.body.getReader(), chunks: Uint8Array[] = []
      let size = 0
      try {
        if (Number(response.headers.get('content-length') ?? 0) > bundleLimits.bytes) throw new Error('Package byte limit exceeded')
        for (;;) {
          signal.throwIfAborted()
          const {done, value} = await reader.read()
          if (done) break
          if ((size += value.byteLength) > bundleLimits.bytes) throw new Error('Package byte limit exceeded')
          chunks.push(value)
        }
        return Buffer.concat(chunks, size)
      } finally { await reader.cancel(); reader.releaseLock() }
    }
    throw new Error('Too many package redirects')
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) throw new Error('Unsupported package URL protocol')
  const file = await open(source, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > bundleLimits.bytes) throw new Error('Package must be a regular file within the bundle byte limit')
    const bytes = Buffer.alloc(info.size + 1)
    let size = 0
    while (size < bytes.length) {
      signal.throwIfAborted()
      const {bytesRead} = await file.read(bytes, size, bytes.length - size, size)
      if (!bytesRead) break
      size += bytesRead
    }
    const after = await file.stat()
    if (size !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) throw new Error('Package file changed during acquisition')
    return bytes.subarray(0, size)
  } finally { await file.close() }
}
