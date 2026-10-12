import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const info = await session.api.info(session.signal)
  const exportValues = async () => {
    const bytes = Buffer.concat(await Array.fromAsync(session.api.export(undefined, session.signal)))
    const value = JSON.parse(bytes.toString()) as {values: unknown[]}
    assert.ok(Array.isArray(value.values))
    return new Set(value.values.map(item => createHash('sha256').update(JSON.stringify(item)).digest('hex')))
  }
  const before = await exportValues(), usage = await session.api.resource('usage', session.signal) as Record<string, unknown>
  assert.equal(usage.completed, 0)
  assert.equal(usage.pending, 0)
  assert.equal(usage.unknown, 0)
  assert.equal(usage.usd, '0')
  const components = await session.api.resource('components', session.signal) as ComponentSnapshot
  const account = await session.api.resource('account', session.signal) as {accountId: string; enrollmentId: string}
  const owned = JSON.parse(await readFile(join(session.profile, 'machine/connection.json'), 'utf8')) as {pid: number; machineId: string}
  assert.equal(owned.machineId, info.machineId)
  const stopped = await fetch(session.api.url + '/machine/stop', {method: 'POST',
    headers: {authorization: 'Bearer ' + session.api.connection.token, 'content-type': 'application/json'},
    body: JSON.stringify({machineId: info.machineId, generation: info.generation}), signal: session.signal})
  assert.equal(stopped.status, 202)
  assert.equal((await stopped.json()).accepted, true)
  // Join the original native process, not just its listener or a readiness bit.
  await session.expect.poll(() => {
    try {process.kill(owned.pid, 0); return false}
    catch (error) {if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true; throw error}
  }, {timeout: 60000}).toBe(true)
  await session.evidence.json('handoff/stopped', {machineId: info.machineId, generation: info.generation, pid: owned.pid})
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
  const after = await session.api.info(session.signal), retained = await exportValues()
  assert.equal(after.machineId, info.machineId)
  assert.equal(after.generation, info.generation)
  assert.ok([...before].every(value => retained.has(value)))
  const reopened = await session.api.resource('components', session.signal) as ComponentSnapshot
  // Device incarnations and activation observations belong to this new process.
  // The saved package selections and configuration must remain exact.
  assert.deepEqual(reopened.selections, components.selections)
  const laterUsage = await session.api.resource('usage', session.signal) as Record<string, unknown>
  // Before any metered dispatch, Usage has no saved total; its observation
  // baseline follows the opening History revision. All financial fields remain
  // exact, and every original History value has already been checked above.
  const {since: previousBaseline, ...totals} = usage
  const {since: currentBaseline, ...laterTotals} = laterUsage
  assert.deepEqual(laterTotals, totals)
  const connected = await session.api.resource('account', session.signal) as {accountId: string; enrollmentId: string}
  assert.equal(connected.accountId, account.accountId)
  assert.equal(connected.enrollmentId, account.enrollmentId)
  await session.evidence.json('result', {admitted: true, originalProcessExited: true, identityRetained: true,
    valuesRetained: true, selectionsRetained: true, accountRetained: true, usageTotalsUnchanged: true,
    usageBaseline: {before: previousBaseline, after: currentBaseline},
    originalValues: before.size, currentValues: retained.size})
}
