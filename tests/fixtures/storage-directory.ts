import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {TestContext} from 'node:test'

// Clients and processes release in reverse acquisition order. Keep their files
// for diagnosis if any release fails, including after a failed test body.
export async function storageDirectory(t: TestContext, prefix: string) {
  const path = await mkdtemp(join(tmpdir(), prefix))
  const owners = new AsyncDisposableStack()
  t.after(async () => {
    try {await owners.disposeAsync()} catch (cause) {
      throw new Error('Fixture storage release is unconfirmed: ' + path, {cause})
    }
    await rm(path, {recursive: true, force: true, maxRetries: 5})
  })
  return {path, signal: t.signal, after: owners.defer.bind(owners)}
}
