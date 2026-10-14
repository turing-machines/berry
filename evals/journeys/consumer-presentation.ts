import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {agentFixture} from '../../tests/fixtures/agent-ui.ts'
import {presentationAnswer, presentationCode} from '../../tests/fixtures/consumer-presentation.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {inspectCodeExpansion} from './code-expansion.ts'

export default async function run(session: DesktopSession) {
  const {page, expect} = session
  await session.connectLocal()
  const local = session.api
  const account: HostChannel = {name: 'account', read: async signal => await local.resource('account', signal) as Json,
    send: async (value, signal) => await local.resource('account', signal, value) as Json,
    async *subscribe(signal) {for await (const value of local.observe('account', signal)) yield value as Json}}
  const f = await agentFixture(join(session.workspace, 'presentation.sqlite'), false, session.log), token = randomBytes(32).toString('hex')
  const host = new Host(f.machine, {token, entry: f.entry, clientOrigin: new URL(page.url()).origin,
    limits: {calls: 32, steps: 256, concurrency: 2, timeout: 120000}}, new SystemClock(), [account], undefined, undefined, session.log)
  try {
    await session.connectRemote({url: await host.listen(), token, sameHost: true})
    await allAgents(page)
    await page.getByRole('button', {name: 'Open assistant', exact: true}).click()
    const composer = page.getByRole('textbox', {name: 'Message', exact: true})
    await composer.fill(presentationAnswer); await composer.press('Enter')
    const code = page.locator('[data-code-block]').filter({hasText: 'typescript'}).first()
    await expect(code.getByRole('button', {name: 'Show all 48 lines', exact: true})).toBeVisible({timeout: 30000})
    await code.getByRole('button', {name: 'Copy code', exact: true}).click()
    await expect.poll(async () => (await session.app.evaluate(({clipboard}) => clipboard.readText())).replace(/\r\n/g, '\n')).toBe(presentationCode)
    await inspectCodeExpansion(session)
    await page.getByRole('button', {name: 'Show full answer', exact: true}).click()
    await expect(page.getByText('Final retained paragraph.', {exact: true})).toBeVisible()
    await page.getByRole('button', {name: 'Collapse answer', exact: true}).click()
    await code.scrollIntoViewIfNeeded()
    await session.evidence.save('native-presentation.png', await page.screenshot(), 'image/png')
    await page.getByRole('button', {name: 'Agent menu', exact: true}).click()
    await page.getByRole('menuitemcheckbox', {name: 'Activity', exact: true}).click()
    const activity = page.getByLabel('Activity history', {exact: true})
    // Public observation intentionally filters private model inputs/results.
    // A presentation change cannot manufacture details that the owner withholds.
    await expect(activity.getByText('generate', {exact: true})).toBeVisible()
    assert.equal(await activity.getByRole('button', {name: 'Call details', exact: true}).count(), 0)
    await session.evidence.save('native-call.png', await page.screenshot(), 'image/png')
    await session.evidence.json('presentation-result', {native: true, code: true, answer: true, privateModelDetails: true, requests: f.requests.length})
    await session.evidence.save('controlled-history.bundle', await f.machine.export(), 'application/json')
  } finally {
    // Restore the packaged machine's capture owner before retiring the private
    // producer, as in the shared client journey. Its own History is saved above.
    try {
      const local = page.getByRole('button', {name: 'Use local machine', exact: true})
      if (await local.isVisible()) await local.click()
      await session.attachLocal()
    } finally {await host.close()}
  }
}
