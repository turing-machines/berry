import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession, input: {email: string}) {
  const {page, expect} = session, local = session.api.connection, localApi = session.api
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  const assistant = async () => {
    await page.getByRole('button', {name: 'Agents', exact: true}).click()
    await page.getByRole('button', {name: 'Open assistant', exact: true}).click()
    await expect(composer).toBeEditable()
  }
  const account = async () => {
    await page.getByRole('button', {name: 'Account menu', exact: true}).click()
    await page.getByRole('button', {name: 'Manage account', exact: true}).click()
  }
  const openHosted = async () => {
    await account()
    await page.getByRole('button', {name: 'Developer settings', exact: true}).click()
    await page.getByRole('button', {name: 'Manage machines', exact: true}).click()
    await page.getByRole('button', {name: 'View machine status', exact: true}).click()
    await page.getByRole('button', {name: 'Open machine', exact: true}).click()
  }
  const signIn = async () => {
    await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
    await page.getByRole('textbox', {name: 'Email', exact: true}).fill(input.email)
    // Public controlled-peer fixture value, never a supplied account secret.
    await page.getByLabel('Password', {exact: true}).fill('controlled-hosted-password')
    await page.getByRole('button', {name: 'Sign in', exact: true}).click()
    await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  }
  await assistant(); await composer.fill('LOCAL'); await composer.press('Enter')
  await expect(page.getByText('assistant: LOCAL', {exact: true})).toBeVisible()
  await composer.fill('Local draft retained')
  await openHosted()
  await expect(page.getByTestId('account-entry')).toBeVisible()
  await signIn(); await assistant()
  await expect(composer).toHaveValue('')
  await expect(page.getByText('assistant: LOCAL', {exact: true})).toHaveCount(0)
  await composer.fill('HOSTED'); await composer.press('Enter')
  await expect(page.getByText('assistant: HOSTED', {exact: true})).toBeVisible()
  await localApi.resource('account', session.signal, {action: 'disconnect'})
  // The first independently issued fixture ticket expires in 65 seconds, so
  // ordinary renewal occurs after five. Keep the original UI and conversation.
  await delay(7000, undefined, {signal: session.signal})
  await composer.fill('INDEPENDENT'); await composer.press('Enter')
  await expect(page.getByText('assistant: INDEPENDENT', {exact: true})).toBeVisible()
  await composer.fill('Hosted draft retained')
  await session.evidence.save('hosted.png', await page.screenshot(), 'image/png')
  // Reconnect through the existing client form; only the isolated local
  // machine's administrative fixture credential enters this helper.
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await page.getByRole('button', {name: 'Settings', exact: true}).click()
  await page.getByRole('button', {name: 'General', exact: true}).click()
  await page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
  await page.getByRole('button', {name: 'Disconnect', exact: true}).click()
  await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(local.url)
  await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(local.token)
  await page.getByRole('button', {name: 'Connect', exact: true}).click()
  await signIn(); await assistant()
  await expect(page.getByText('assistant: LOCAL', {exact: true})).toBeVisible()
  await expect(composer).toHaveValue('Local draft retained')
  const localDraft = await composer.inputValue() === 'Local draft retained'
  await openHosted(); await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  await assistant(); await expect(composer).toHaveValue('Hosted draft retained')
  await expect(page.getByText('assistant: INDEPENDENT', {exact: true})).toBeVisible()
  const observed = await localApi.resource('account', session.signal) as {access: unknown}
  assert.ok(observed.access)
  await session.evidence.json('result', {localDraft, hostedDraft: await composer.inputValue() === 'Hosted draft retained', independentLogout: true})
}
