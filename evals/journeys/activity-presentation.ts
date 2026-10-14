import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {Host} from '../../composition/host.ts'
import {activityCommand, activityPresentationFixture} from '../../tests/fixtures/activity-presentation.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const local = session.api, {page, expect} = session
  const account: HostChannel = {name: 'account', read: async signal => await local.resource('account', signal) as Json,
    send: async (value, signal) => await local.resource('account', signal, value) as Json,
    async *subscribe(signal) {for await (const value of local.observe('account', signal)) yield value as Json}}
  const f = await activityPresentationFixture(), token = randomBytes(32).toString('hex')
  const host = new Host(f.machine, {token, clientOrigin: new URL(page.url()).origin,
    limits: {calls: 8, steps: 32, concurrency: 1, timeout: 120000}}, f.clock, [account])
  try {
    const original = await f.machine.value(f.chunk)
    await session.connectRemote({url: await host.listen(), token, sameHost: true})
    await allAgents(page)
    await page.getByRole('button', {name: 'Open activity_fixture', exact: true}).click()
    const feed = page.getByTestId('conversation-history'), cards = feed.getByTestId('activity-report')
    await expect(cards).toHaveCount(3, {timeout: 30000})
    const revision = f.machine.revision
    await expect(feed.getByLabel('Progress', {exact: true})).toHaveCount(0)
    await expect(feed.locator('[data-code-block]')).toHaveCount(0)
    const heights = await cards.evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))
    assert.ok(heights.every(height => height <= 34), 'Closed actions fit a single compact journal line')
    const entryHeights = await cards.evaluateAll(rows => rows.map(row => row.closest('[data-testid="feed-entry"]')!.getBoundingClientRect().height))
    assert.ok(entryHeights.every(height => height <= 34), 'Per-action metadata cannot add another journal line')
    await expect(feed.getByText('Reported by agent', {exact: false})).toHaveCount(0)
    const retained = cards.nth(0), current = cards.nth(2)
    await retained.getByRole('button', {name: 'Agent activity: Unknown', exact: true}).click()
    const code = retained.locator('[data-code-block]')
    await expect(code.getByRole('button', {name: 'Show all 73 lines', exact: true})).toBeVisible()
    assert.equal(await code.locator('pre').innerText(), activityCommand.split('\n').slice(0, 12).join('\n'))
    await code.getByRole('button', {name: 'Copy code', exact: true}).click()
    await expect.poll(async () => (await session.app.evaluate(({clipboard}) => clipboard.readText())).replace(/\r\n/g, '\n')).toBe(activityCommand)
    await code.getByRole('button', {name: 'Show all 73 lines', exact: true}).click()
    assert.equal(await code.locator('pre').innerText(), activityCommand)
    await code.getByRole('button', {name: 'Collapse code', exact: true}).click()
    await session.evidence.save('retained-command.png', await page.screenshot(), 'image/png')
    await retained.getByRole('button', {name: 'Agent activity: Unknown', exact: true}).click()
    await session.evidence.save('activity-compact.png', await page.screenshot(), 'image/png')
    await current.getByRole('button').first().click()
    await expect(current.locator('[data-code-block]')).toHaveCount(1)
    await expect(current.getByRole('button', {name: /: Completed$/})).toBeVisible()
    await page.setViewportSize({width: 390, height: 844})
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await session.evidence.save('current-command-narrow.png', await page.screenshot(), 'image/png')
    await current.getByRole('button').first().click()
    const narrowHeights = await cards.evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))
    assert.ok(narrowHeights.every(height => height <= 34), 'Narrow action titles remain one line')
    await page.emulateMedia({colorScheme: 'dark'})
    await session.evidence.save('activity-compact-dark.png', await page.screenshot(), 'image/png')
    await page.reload()
    await allAgents(page)
    await page.getByRole('button', {name: 'Open activity_fixture', exact: true}).click()
    await expect(cards).toHaveCount(3, {timeout: 30000})
    await expect(feed.locator('[data-code-block]')).toHaveCount(0)
    assert.deepEqual(await f.machine.value(f.chunk), original, 'Rendering never changes original retained evidence')
    assert.equal(f.machine.revision, revision, 'Inspection and reload never dispatch work or change History')
    await session.evidence.json('result', {retainedActivity: true, commonReports: true, foldedCode: true,
      exactCopy: true, compactHeaders: true, journalRows: true, reload: true, immutableHistory: true, narrowOverflow: false, heights, entryHeights, narrowHeights})
  } catch (error) {
    await session.evidence.save('failure-before-cleanup.png', await page.screenshot(), 'image/png')
    await session.evidence.json('failure-before-cleanup', {url: page.url(), text: (await page.locator('body').innerText()).slice(0, 12000)})
    throw error
  } finally {
    try {await session.attachLocal()}
    finally {await host.close()}
  }
}
