import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {test} from 'node:test'
import {localACP} from '../host/local-acp.ts'
import {controlledACP} from './fixtures/acp.ts'
import type {Value} from '../runtime/memory/value.ts'
import {assembleControl} from '../runtime/runtime.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {OwnedProcess} from '../adapters/computer/owned-process.ts'
import {ACPAccount} from '../adapters/acp/account.ts'

test('physical retirement invalidates only the selected ACP process and its inventory cursor', {
  timeout: 30000,
}, async t => {
  const chosen = await controlledACP(t, 'chosen', 'Chosen')
  const other = await controlledACP(t, 'other', 'Other')
  const configuration = JSON.parse(await readFile(chosen.configuration, 'utf8'))
  configuration.accounts.push(...JSON.parse(await readFile(other.configuration, 'utf8')).accounts)
  await writeFile(chosen.configuration, JSON.stringify(configuration))
  for (const {cwd, home} of [chosen, other]) await writeFile(join(home, 'sessions.json'),
    JSON.stringify(Array.from({length: 65}, (_, i) => ({id: String(i), cwd}))))

  const provider = await localACP(chosen.configuration, chosen.profile, t.signal)
  const runtime = assembleControl({id: 'inventory', identify: randomUUID, clock: new SystemClock(), bindings: [...provider.facilities().values()],
    limits: {sessions: 2, calls: 8, dispatches: 2, receipts: 16, cleanupMs: 5000, valueBytes: 262144, io: {messages: 2, bytes: 65536}}})
  const release = t.mock.method(ACPAccount.prototype, 'release')
  async function run(operation: string, input: Value) {
    const handle = (await runtime.start(operation, input, {permissions: [operation], deadline: Date.now() + 10000})).attachment!
    return (await handle.done).thread.call.outcome!
  }
  const list = (account: string, cursor?: string) => run('acp.sessions.list', {account, ...(cursor && {cursor})})
  try {
    assert.equal((await run('acp.accounts.list', {})).status, 'completed')
    assert.equal((await list('absent')).status, 'failed')
    assert.equal(release.mock.callCount(), 0)
    const otherPage = await list('other'), chosenPage = await list('chosen')
    const otherCursor = (otherPage.value as {next: string}).next, old = (chosenPage.value as {next: string}).next
    assert.ok(otherCursor && old)
    // The original handle loses its stop receipt. The placement can still
    // attach to that exact process and confirm its exit.
    t.mock.method(OwnedProcess.prototype, 'stop', async () => {throw new Error('Lost stop receipt')}, {times: 1})
    assert.equal((await list('chosen')).status, 'unknown')
    assert.equal((await list('chosen', old)).status, 'failed')
    assert.equal((await list('chosen')).status, 'completed')
    const last = await list('other', otherCursor)
    assert.equal(last.status, 'completed')
    assert.equal((last.value as {items: Value[]}).items.length, 1)
    assert.deepEqual(release.mock.calls.map(call => (call.this as ACPAccount).placement.id), ['other', 'chosen', 'chosen', 'chosen', 'chosen', 'other'])
  } finally {try {await runtime.close()} finally {await provider.close()}}
})
