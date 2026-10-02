import assert from 'node:assert/strict'
import {readFile, stat, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import type {DesktopSession} from '../windows/session.ts'
import {History} from '../../machine/history/history.ts'
import {FileStore} from '../../adapters/stores/file.ts'

export default async function run(session: DesktopSession, input: {fixture: string; records: number}) {
  // Seed only this unopened evaluation profile. The measured owner below is the
  // manifest-pinned packaged backend launched by DesktopSession.
  const history = await History.open(new FileStore(join(session.profile, 'machine', 'machine.sqlite')),
    () => {throw Error('Expected retained fixture identity')},
    {bundle: await readFile(input.fixture), bundleLimits: {bytes: 100000000, values: 200000}})
  assert.equal(history.machineId, 'startup-stress')
  await history.close()
  await writeFile(join(session.workspace, 'reset-witness.txt'), 'Owned stress fixture file.')
  const start = performance.now()
  await session.connectLocal()
  const openMs = performance.now() - start, before = await session.api.info(session.signal)
  const view = await session.api.inspect('execution-0', session.signal)
  const records = view.ports[view.id]!.records
  assert.equal(records.length, input.records)
  assert.equal(records[0]!.id, 'message-0')
  assert.equal(records.at(-1)!.id, `message-${input.records - 1}`)
  assert.equal(view.outcome?.status, 'completed')
  await session.evidence.save('before-reset.bundle', session.api.export(undefined, session.signal,
    {bytes: 100000000, values: 200000}), 'application/vnd.berry.bundle')
  await session.page.getByRole('button', {name: 'Settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  const resetting = performance.now()
  await session.page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
  const after = await session.wait(() => session.api.info(session.signal).catch(() => undefined),
    value => !!value && value.machineId === before.machineId && value.generation > before.generation)
  assert.ok(after)
  const composer = session.page.getByRole('textbox', {name: 'Message', exact: true})
  await session.expect(composer).toBeEditable()
  await composer.fill('Unsent reset verification draft')
  await session.expect(session.page.getByRole('button', {name: 'Send', exact: true})).toBeEnabled()
  await composer.fill('')
  const resetMs = performance.now() - resetting
  await assert.rejects(stat(join(session.workspace, 'reset-witness.txt')), {code: 'ENOENT'})
  await session.expect(session.page.getByRole('button', {name: 'Agents', exact: true})).toBeVisible()
  await session.evidence.json('result', {records: input.records, observed: records.length, openMs, resetMs,
    before: before.machineId, after: after.machineId, generationBefore: before.generation, generationAfter: after.generation})
}
