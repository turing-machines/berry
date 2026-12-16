import {link, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {replaceFile} from './replace.ts'

// Stage on the destination filesystem. Explicit outputs must be unused;
// a rebuild replaces its previous artifact only after all bytes are ready.
export async function publishFile(path: string, bytes: Uint8Array | AsyncIterable<Uint8Array>, mode: 'create' | 'replace', signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const directory = await mkdtemp(join(dirname(path), '.berry-write-'))
  const staged = join(directory, 'data')
  try {
    await writeFile(staged, bytes, {flag: 'wx', mode: 0o600, signal})
    signal.throwIfAborted()
    if (mode === 'replace') await replaceFile(staged, path, signal)
    else await link(staged, path)
  } finally {await rm(directory, {recursive: true, force: true})}
}
