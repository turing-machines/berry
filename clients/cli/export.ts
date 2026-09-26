import { createWriteStream } from 'node:fs'
import { link, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setImmediate } from 'node:timers/promises'

// Publish only a complete bundle and never overwrite the destination. Staging
// beside it keeps the final exclusive link on the same filesystem.
export async function writeBundle(path: string, chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const directory = await mkdtemp(join(dirname(path), '.berry-export-'))
  const staged = join(directory, 'bundle')
  async function* source() {
    let bytes = 0
    for await (const chunk of chunks) {
      signal.throwIfAborted()
      yield chunk
      bytes += chunk.byteLength
      if (bytes >= 262_144) { bytes = 0; await setImmediate(undefined, { signal }) }
    }
  }
  try {
    await pipeline(source(), createWriteStream(staged, { flags: 'wx', mode: 0o600 }), { signal })
    signal.throwIfAborted()
    await link(staged, path)
  } finally { await rm(directory, { recursive: true, force: true }) }
}
