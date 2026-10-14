import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession) {
  const {page, expect, signal} = session
  await session.connectLocal()
  const before = await session.api.instances(signal)
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  await composer.fill('Keep this draft while the connection is verified')
  const release = Promise.withResolvers<void>()
  let held = false
  await page.route('**/instances?*', async route => {
    if (held) {await route.continue(); return}
    held = true
    const response = await route.fetch()
    await release.promise
    await route.fulfill({response})
  })
  try {
    await page.reload({waitUntil: 'domcontentloaded'})
    await expect.poll(() => held).toBe(true)
    await page.getByRole('button', {name: 'Agents', exact: true}).click()
  } finally {release.resolve()}
  await expect(page.getByRole('button', {name: 'Manage Assistant', exact: true})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Reconnect workspace', exact: true})).toHaveCount(0)
  await page.unrouteAll({behavior: 'wait'})
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await expect(composer).toHaveValue('Keep this draft while the connection is verified')
  const after = await session.api.instances(signal)
  assert.deepEqual(after.map(item => item.id), before.map(item => item.id))
  const executions = await Promise.all(after.map(item => session.api.inspect(item.executionId, signal)))
  assert.ok(executions.every(item => item.calls.length === 0))
  await session.evidence.json('result', {held, identityRetained: true, draftRetained: true, noInference: true})
  await session.evidence.save('connected.png', await page.screenshot(), 'image/png')
}
