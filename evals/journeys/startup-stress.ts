import {settings} from '../../tests/fixtures/client-navigation.ts'
import assert from 'node:assert/strict'
import {readFile, stat, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import type {DesktopSession} from '../windows/session.ts'
import {History} from '../../machine/history/history.ts'
import {FileStore} from '../../adapters/stores/file.ts'

export default async function run(session: DesktopSession, input: {fixture: string; records: number; kind?: 'ports' | 'trajectory'}) {
  // Seed only this unopened evaluation profile. The measured owner below is the
  // manifest-pinned packaged backend launched by DesktopSession.
  const history = await History.open(new FileStore(join(session.profile, 'machine', 'machine.sqlite')),
    () => {throw Error('Expected retained fixture identity')},
    {bundle: await readFile(input.fixture), bundleLimits: {bytes: 1000000000, values: 2000000}})
  const trajectory = input.kind === 'trajectory'
  assert.equal(history.machineId, trajectory ? 'trajectory-stress' : 'startup-stress')
  await history.close()
  await writeFile(join(session.workspace, 'reset-witness.txt'), 'Owned stress fixture file.')
  const start = performance.now()
  await session.connectLocal()
  const openMs = performance.now() - start, before = await session.api.info(session.signal)
  const view = await session.api.inspect(trajectory ? 'trajectory' : 'execution-0', session.signal)
  const records = view.ports[view.id]!.records
  assert.equal(records.length, trajectory ? input.records / 5 : input.records)
  if (trajectory) assert.equal(view.calls.length, input.records / 5)
  assert.equal(records[0]!.id, 'message-0')
  assert.equal(records.at(-1)!.id, `message-${records.length - 1}`)
  assert.equal(view.outcome?.status, 'completed')
  await session.evidence.save('before-reset.bundle', session.api.export(undefined, session.signal,
    {bytes: 1000000000, values: 2000000}), 'application/vnd.berry.bundle')
  await settings(session.page)
  await session.page.getByRole('button', {name: 'General', exact: true}).click()
  await session.page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  const resetting = performance.now()
  await session.page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
  const after = await session.wait(() => session.api.info(session.signal).catch(() => undefined),
    value => !!value && value.machineId === before.machineId && value.generation > before.generation)
  assert.ok(after)
  await session.page.getByRole('button', {name: 'Home', exact: true}).click()
  await session.page.getByRole('button', {name: 'Open Assistant', exact: true}).click()
  const composer = session.page.getByRole('textbox', {name: 'Message', exact: true})
  await session.expect(composer).toBeEditable()
  await composer.fill('Unsent reset verification draft')
  await session.expect(session.page.getByRole('button', {name: 'Send', exact: true})).toBeEnabled()
  await composer.fill('')
  const resetMs = performance.now() - resetting
  await assert.rejects(stat(join(session.workspace, 'reset-witness.txt')), {code: 'ENOENT'})
  await session.expect(session.page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  await session.evidence.json('result', {records: input.records, observed: records.length * (trajectory ? 5 : 1), openMs, resetMs,
    before: before.machineId, after: after.machineId, generationBefore: before.generation, generationAfter: after.generation})
}
