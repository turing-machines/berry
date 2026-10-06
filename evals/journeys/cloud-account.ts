import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import {accountLink} from '../../clients/shared/account-link.ts'

type Observation = {phase: string; busy: boolean; machineId: string; enrollmentId: string; browserURL: string | null}

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const initial = await session.api.resource('components', session.signal) as ComponentSnapshot
  assert.ok(!initial.selections.some(item => item.selection?.package.id === 'berry-cloud'), 'Cloud is optional')
  const pkg = initial.packages.find(item => item.id === 'berry-cloud')!
  assert.ok(pkg)
  await session.api.resource('components', session.signal, {id: 'cloud', version: 0, selection: {package: pkg.id, revision: pkg.revision, enabled: true}})
  await session.page.getByRole('button', {name: 'Settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Components', exact: true}).click()
  await session.page.getByRole('button', {name: 'Apply component changes', exact: true}).click()
  await session.expect(session.page.getByTestId('component-changes-pending')).not.toBeVisible({timeout: 60000})
  await session.attachLocal()
  const open = async () => {
    await session.page.getByRole('button', {name: 'Home', exact: true}).click()
    await session.page.getByRole('button', {name: 'Tools', exact: true}).click()
    await session.page.getByRole('button', {name: 'Open Berry Cloud', exact: true}).click()
  }
  await open()
  await session.expect(session.page.getByRole('button', {name: 'Sign in or create account', exact: true})).toBeEnabled()
  const applied = await session.api.resource('components', session.signal) as ComponentSnapshot
  const channel = applied.activation.views.find(view => view.owner === 'cloud' && view.profile === 'berry-cloud-account-v1')!.resource
  const read = () => session.api.resource(channel, session.signal) as Promise<Observation>
  const before = await read()
  assert.equal(before.phase, 'signed-out')
  // The public "secret" field is an immutable reference name, never a value.
  // Preserve the exact public contract while retaining host-value scanning.
  await session.evidence.save('signed-out', Buffer.from(JSON.stringify(before)), 'application/json')
  // Observe the existing OS handoff at its boundary. Never launch an account
  // page in the user's browser from an isolated acceptance profile.
  await session.app.evaluate(electron => {
    electron.shell.openExternal = async (url: string) => {Object.assign(globalThis, {berryAccountWitness: url})}
  })
  await session.page.getByRole('button', {name: 'Sign in or create account', exact: true}).click()
  await session.page.getByRole('button', {name: 'Open browser to sign in', exact: true}).click()
  const observed = await session.app.evaluate(() => (globalThis as unknown as {berryAccountWitness: string}).berryAccountWitness)
  assert.equal(accountLink(observed), observed)
  assert.equal(new URL(observed).origin, 'https://billing.stage.strawberry.ai')
  const foreignRefused = await session.page.evaluate(async url => {
    try {await (window as unknown as {berry: {openAccount(url: string, machineId: string): Promise<void>}}).berry.openAccount(url, 'another-machine'); return false}
    catch {return true}
  }, observed)
  assert.equal(foreignRefused, true)
  await session.page.getByRole('button', {name: 'Cancel sign-in', exact: true}).click()
  const cancelled = await session.wait(read, value => !value.busy && value.phase === 'signed-out')
  await session.expect(session.page.getByRole('button', {name: 'Sign in or create account', exact: true})).toBeEnabled()
  await session.expect(session.page.getByRole('button', {name: 'Open browser to sign in', exact: true})).not.toBeVisible()
  assert.equal(cancelled.browserURL, null)
  assert.equal((await session.api.resource('secrets', session.signal) as SecretsSnapshot).entries.length, 0)
  await session.evidence.save('cancelled', Buffer.from(JSON.stringify(cancelled)), 'application/json')
  await session.evidence.save('account.png', await session.page.screenshot({fullPage: true}), 'image/png')
  await session.close(); await session.launch(); await session.attachLocal(); await open()
  const reopened = await read()
  await session.expect(session.page.getByRole('button', {name: 'Sign in or create account', exact: true})).toBeEnabled()
  assert.equal(reopened.enrollmentId, before.enrollmentId); assert.equal(reopened.machineId, before.machineId)
  assert.equal(reopened.phase, 'signed-out')
  await session.evidence.save('reopened', Buffer.from(JSON.stringify(reopened)), 'application/json')
  await session.evidence.json('result', {optional: true, browserIPC: true, refusedForeignMachine: foreignRefused, cancelled: true, retained: true})
}
