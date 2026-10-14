import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {lease} from '../evals/lease.ts'

test('switching releases a scheduling waiter while preserving writer exclusion and its original owner', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-mode-'))
  const previous = process.env.BERRY_WORKLOAD_CONFIG
  const config = join(directory, 'config.json')
  await writeFile(config, JSON.stringify({windowsDirectory: directory}))
  process.env.BERRY_WORKLOAD_CONFIG = config
  let original: (() => Promise<void>) | undefined
  try {
    original = await lease('test-device', directory, directory)
    let acquired = false
    const waiting = lease('test-device', directory, directory, AbortSignal.timeout(3000), true).then(release => {acquired = true; return release})
    await delay(30)
    assert.equal(acquired, false)
    await writeFile(join(directory, 'mode'), 'unrestricted\n')
    const release = await waiting
    await release()
    // Match the OS owners: a malformed update retains the accepted mode,
    // rather than silently recreating a scheduling queue.
    await writeFile(join(directory, 'mode'), 'incomplete')
    await (await lease('test-device', directory, directory, undefined, true))()
    await assert.rejects(lease('test-device', directory, directory), /reserved/)
    await writeFile(join(directory, 'mode'), 'guarded\n')
    await assert.rejects(lease('test-device', directory, directory, undefined, true), /reserved/)
    await original(); original = undefined
    await (await lease('test-device', directory, directory, undefined, true))()
  } finally {
    await original?.()
    if (previous === undefined) delete process.env.BERRY_WORKLOAD_CONFIG
    else process.env.BERRY_WORKLOAD_CONFIG = previous
    await rm(directory, {recursive: true, force: true})
  }
})
