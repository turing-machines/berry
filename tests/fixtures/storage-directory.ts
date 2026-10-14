import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {TestContext} from 'node:test'

// Persistent writers must finish their own checkpoint/close before reclamation.
// Node's after hooks run in registration order, not acquisition order.
export function storageDirectory(t: TestContext, prefix: string) {
  const path = mkdtempSync(join(tmpdir(), prefix))
  const owners: {close(): Promise<void>}[] = []
  t.after(async () => {
    const errors: unknown[] = []
    for (const owner of owners.toReversed()) try {await owner.close()} catch (error) {errors.push(error)}
    if (errors.length) throw new AggregateError(errors, 'Fixture storage release is unconfirmed: ' + path)
    rmSync(path, {recursive: true, force: true})
  })
  return {path, own<T extends {close(): Promise<void>}>(owner: T): T {
    owners.push(owner)
    return owner
  }}
}
