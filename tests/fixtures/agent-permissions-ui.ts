import type {Page, expect as Expect} from '../../clients/app/node_modules/@playwright/test/index.js'

export async function agentPermissionsUI(page: Page, expect: typeof Expect,
  control: (operation: 'load' | 'hold' | 'release') => Promise<void>, screenshot: (name: string) => Promise<unknown>) {
  const main = page.locator('#workspace-main').first(), composer = main.getByRole('textbox', {name: 'Message', exact: true})
  await composer.fill('Keep my NOCTURNE website and show Higgsfield access'); await composer.press('Enter')
  const feed = main.getByTestId('conversation-history'), card = feed.frameLocator('iframe[title="Website Tool access"]')
  const higgsfield = card.getByRole('checkbox', {name: 'Higgsfield', exact: true})
  await expect(higgsfield).toBeVisible(); await expect(higgsfield).not.toBeChecked()
  await expect(card.getByText('Tool access · Website builder', {exact: true})).toBeVisible()
  await expect(card.getByText('Suggested for this task', {exact: false})).toBeVisible()
  const redirected = await higgsfield.evaluate(() => new Promise<string>(resolve => {
    const channel = new MessageChannel()
    channel.port1.onmessage = event => {channel.port1.close(); resolve(event.data.error ?? 'unexpected acceptance')}
    parent.postMessage({protocol: 'berry.ui/1', command: {operation: 'configure_conversation', version: 0,
      permissions: ['higgsfield.mcp'], instanceId: 'another-conversation'}}, '*', [channel.port2])
  }))
  expect(redirected).toContain('opened current catalog interface')
  await screenshot('permission-card.png')
  let lost = false, accepted = false, writes = 0
  await page.route('**/instances/*/settings', async route => {
    if (route.request().method() === 'POST') writes++
    if (route.request().method() !== 'POST' || lost) {await route.continue(); return}
    lost = true
    const receipt = await route.fetch()
    expect(receipt.ok()).toBe(true)
    await route.abort('failed')
    accepted = true
  })
  await higgsfield.click()
  await expect.poll(() => accepted).toBe(true)
  await page.reload()
  await expect(higgsfield).toBeChecked()
  await expect(card.getByText('Current access is applied.', {exact: true})).toBeVisible()
  expect(writes).toBe(1)
  await page.unroute('**/instances/*/settings')
  await page.reload()
  await expect(higgsfield).toBeChecked()
  await control('load')
  await composer.fill('Check the Higgsfield balance for my NOCTURNE website'); await composer.press('Enter')
  await expect(main.getByText('NOCTURNE context is retained.', {exact: true}).last()).toBeVisible()
  await control('hold')
  await composer.fill('Keep working on the original site'); await composer.press('Enter')
  await higgsfield.uncheck()
  await expect(higgsfield).not.toBeChecked()
  await expect(card.getByText('Saved. Applies after the current response finishes.', {exact: true})).toBeVisible()
  await page.reload()
  await expect(higgsfield).not.toBeChecked()
  await control('release')
  await expect(card.getByText('Current access is applied.', {exact: true})).toBeVisible()
  await control('load')
  await composer.fill('Can you still use Higgsfield?'); await composer.press('Enter')
  await expect(main.getByText('Higgsfield access is not granted.', {exact: true})).toBeVisible()
  await page.setViewportSize({width: 640, height: 900})
  await expect(higgsfield).toBeVisible()
  await screenshot('revoked-in-same-conversation.png')
}
