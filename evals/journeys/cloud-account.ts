import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

type Observation = {phase: string; busy: boolean; machineId: string; enrollmentId: string; message: string}

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const initial = await session.api.resource('components', session.signal) as ComponentSnapshot
  assert.ok(!initial.packages.some(item => item.id === 'berry-cloud'), 'The account is not a removable package')
  const open = async () => {
    await session.page.getByRole('button', {name: 'Settings', exact: true}).click()
    await session.page.getByRole('button', {name: 'Account', exact: true}).click()
  }
  await open()
  await session.expect(session.page.getByRole('button', {name: 'Sign in to Berry', exact: true})).toBeEnabled()
  const read = () => session.api.resource('account', session.signal) as Promise<Observation>
  const before = await read()
  assert.equal(before.phase, 'signed-out')
  await session.evidence.save('signed-out', Buffer.from(JSON.stringify(before)), 'application/json')
  let browserOpened = false
  await session.app.evaluate(electron => {electron.shell.openExternal = async () => {Object.assign(globalThis, {berryAccountBrowserOpened: true})}})
  await session.page.getByRole('button', {name: 'Create account', exact: true}).click()
  await session.expect(session.page.getByRole('textbox', {name: 'Name', exact: true})).toBeVisible()
  // Local validation, with no account creation, email or provider request.
  await session.page.getByRole('textbox', {name: 'Email', exact: true}).fill('invalid-address')
  await session.page.getByLabel('Password', {exact: true}).fill('controlled-fixture-password')
  await session.page.getByRole('button', {name: 'Create Berry account', exact: true}).click()
  await session.expect(session.page.getByText('Enter a valid email address', {exact: true})).toBeVisible()
  await session.expect(session.page.getByLabel('Password', {exact: true})).toHaveValue('')
  browserOpened = await session.app.evaluate(() => Boolean((globalThis as unknown as {berryAccountBrowserOpened?: boolean}).berryAccountBrowserOpened))
  assert.equal(browserOpened, false)
  assert.equal((await session.api.resource('secrets', session.signal) as SecretsSnapshot).entries.length, 0)
  await session.evidence.save('account.png', await session.page.screenshot({fullPage: true}), 'image/png')
  await session.close(); await session.launch(); await session.attachLocal(); await open()
  const reopened = await read()
  await session.expect(session.page.getByRole('button', {name: 'Sign in to Berry', exact: true})).toBeEnabled()
  assert.equal(reopened.enrollmentId, before.enrollmentId); assert.equal(reopened.machineId, before.machineId)
  assert.equal(reopened.phase, 'signed-out')
  await session.evidence.save('reopened', Buffer.from(JSON.stringify(reopened)), 'application/json')
  await session.evidence.json('result', {builtIn: true, nativeForms: true, noBrowserHandoff: !browserOpened, retained: true})
}
