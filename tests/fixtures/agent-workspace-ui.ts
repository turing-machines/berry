import type {Page, expect as Expect} from '../../clients/app/node_modules/@playwright/test/index.js'
import {options, switchTo, startupView} from './client-navigation.ts'
import {readFileSync} from 'node:fs'

// One behavioral journey for Chromium and the packaged Windows renderer.
export async function agentWorkspaceUI(page: Page, expect: typeof Expect, finishWork: () => Promise<void>, screenshot: (name: string) => Promise<unknown>, verifyExternal?: () => Promise<void>) {
  const main = page.locator('#workspace-main:visible').first(), dock = page.locator('#workspace-dock:visible').first()
  const composer = main.getByRole('textbox', {name: 'Message', exact: true})
  await composer.fill('Delegate website')
  const primaryTitle = await page.getByTestId('window-title').innerText()
  await composer.press('Enter')
  const feed = main.getByTestId('conversation-history')
  const chip = feed.frameLocator('iframe[title="Site workshop"]').getByTestId('catalog-reference')
  await chip.waitFor({state: 'visible'})
  await expect(chip).toContainText('Site workshop')
  await expect(chip).toContainText('Create the cinematic website')
  await expect(page.getByTestId('related-work')).toHaveCount(0)
  const positions = await feed.getByTestId('conversation-message').evaluateAll(rows => rows.map(row => ({
    position: Number(row.getAttribute('data-position')), text: row.textContent, chip: !!row.querySelector('iframe[title="Site workshop"]'),
  })))
  const input = positions.find(row => row.text?.includes('Delegate website'))!, publication = positions.find(row => row.chip)!
  expect(publication.position).toBeGreaterThan(input.position)
  const frame = feed.frameLocator('iframe[title="Site workshop"]')
  const refused = await frame.getByTestId('catalog-reference').evaluate(async () => {
    const ui = (window as unknown as {berryUI: {openReference(reference: unknown): Promise<unknown>}}).berryUI
    try {await ui.openReference({kind: 'instance', id: 'missing-instance'}); return 'unexpected navigation'}
    catch (error) {return error instanceof Error ? error.message : String(error)}
  })
  expect(refused).toContain('unavailable')
  await chip.click()
  const peerComposer = dock.getByRole('textbox', {name: 'Message', exact: true})
  await expect(dock.getByText('Building section 12.', {exact: true})).toBeVisible()
  await peerComposer.focus()
  await expect(page.getByTestId('window-title')).toHaveText('Site workshop')
  await expect(page.locator('#window-bar').getByText('Running', {exact: true})).toBeVisible()
  await expect(dock.locator('#workspace-header')).toHaveCount(0)
  await composer.fill('Main draft remains here')
  await expect(page.getByTestId('window-title')).not.toHaveText('Site workshop')
  await peerComposer.fill('Dock draft remains here')
  await chip.focus()
  await expect(page.getByTestId('window-title')).toHaveText(primaryTitle)
  await peerComposer.focus()
  await expect(page.getByTestId('window-title')).toHaveText('Site workshop')
  await screenshot('working.png')
  const dockWidth = (await dock.boundingBox())!.width
  await page.evaluate(() => {
    const widths: number[] = [], watch = {widths, frame: 0}
    const sample = () => {
      for (const node of document.querySelectorAll('#workspace-dock')) {
        if (node.getClientRects().length) widths.push(node.getBoundingClientRect().width)
      }
      watch.frame = requestAnimationFrame(sample)
    }
    Object.assign(window, {workspaceFrames: watch}); sample()
  })
  await switchTo(page, 'Site workshop')
  await expect(main.getByText('Building section 12.', {exact: true})).toBeVisible()
  await expect(composer).toHaveValue('')
  await composer.fill('Recipient main draft')
  await startupView(page)
  await expect(composer).toHaveValue('Main draft remains here')
  await expect(peerComposer).toHaveValue('Dock draft remains here')
  const widths = await page.evaluate(async () => {
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    const watch = (window as unknown as {workspaceFrames: {widths: number[]; frame: number}}).workspaceFrames
    cancelAnimationFrame(watch.frame); return watch.widths
  })
  expect(widths.length).toBeGreaterThan(0)
  expect([...new Set(widths.filter(width => Math.abs(width - dockWidth) > 1))],
    `Every visible dock frame retains its split width (${dockWidth})`).toEqual([])
  await page.reload()
  await expect(composer).toHaveValue('Main draft remains here')
  await expect(peerComposer).toHaveValue('Dock draft remains here')
  await page.setViewportSize({width: 640, height: 900})
  await expect(peerComposer).toBeVisible()
  await peerComposer.focus()
  await options(page)
  await page.getByRole('menuitem', {name: 'Close agent', exact: true}).click()
  await expect(dock).toHaveCount(0)
  await expect(composer).toHaveValue('Main draft remains here')
  await page.setViewportSize({width: 1180, height: 900})
  const openSaved = main.getByRole('button', {name: 'Open interface: Site workshop', exact: true})
  if (await openSaved.count()) await openSaved.click()
  await chip.click()
  await expect(peerComposer).toHaveValue('Dock draft remains here')
  await peerComposer.fill('Working?'); await peerComposer.press('Enter')
  await expect(dock.getByText('Received: Working?', {exact: true})).toBeVisible()
  await composer.fill('Show file'); await composer.press('Enter')
  const later = await feed.getByTestId('conversation-message').filter({hasText: 'Show file'}).getAttribute('data-position')
  expect(Number(later)).toBeGreaterThan(publication.position)
  await feed.frameLocator('iframe[title="workspace.txt"]').getByTestId('catalog-reference').click()
  await expect(page.getByRole('button', {name: 'Download file', exact: true})).toBeVisible()
  await expect(page.getByText('Workspace file.', {exact: true})).toBeVisible()
  await expect(page.getByText('workspace.txt', {exact: true}).last()).toBeVisible()
  await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
  await main.getByTestId('file-attachment').click()
  await expect(page.getByRole('button', {name: 'Download file', exact: true})).toBeVisible()
  await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
  let mediaRequests = 0, unavailable = false
  const video = readFileSync(new URL('./attachment.mp4', import.meta.url))
  await page.route('https://media.example.test/original.mp4', async route => {
    mediaRequests++
    await route.fulfill({status: 200, contentType: 'video/mp4', body: unavailable ? Buffer.from('Unavailable media') : video,
      headers: {'cache-control': 'no-store', 'access-control-allow-origin': '*'}})
  })
  await composer.fill('Show media'); await composer.press('Enter')
  const mediaChip = feed.frameLocator('iframe[title="original.mp4"]').getByTestId('catalog-reference')
  await expect(mediaChip).toBeVisible()
  expect(mediaRequests).toBe(0)
  await verifyExternal?.()
  await mediaChip.click()
  const closeViewer = page.getByRole('button', {name: 'Close viewer', exact: true})
  await expect(closeViewer).toBeVisible()
  if (await page.evaluate(() => !!(window as unknown as {berry?: {chrome?: unknown}}).berry?.chrome)) {
    const closeBounds = (await closeViewer.boundingBox())!, bar = (await page.locator('#window-bar').boundingBox())!
    expect(closeBounds.y).toBeGreaterThanOrEqual(bar.y + bar.height)
  }
  await page.keyboard.press('Escape')
  await expect(closeViewer).toHaveCount(0)
  await mediaChip.click()
  await page.getByTestId('viewer-background').click({position: {x: 3, y: 3}})
  await expect(closeViewer).toHaveCount(0)
  await mediaChip.click()
  const modal = page.getByRole('dialog', {name: 'File viewer', exact: true})
  const bounds = (await modal.boundingBox())!
  await page.mouse.click(Math.max(1, bounds.x - 3), bounds.y + bounds.height / 2)
  await expect(closeViewer).toHaveCount(0)
  await mediaChip.click()
  const player = page.locator('video[aria-label="original.mp4"]')
  await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2)
  expect(await player.evaluate((node: HTMLVideoElement) => node.videoWidth)).toBe(128)
  await player.evaluate((node: HTMLVideoElement) => {node.muted = true})
  await player.click({position: {x: 22, y: (await player.boundingBox())!.height - 48}})
  await expect(closeViewer).toBeVisible()
  await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(0)
  await page.getByRole('button', {name: 'Open in side dock', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Expand viewer', exact: true})).toBeVisible()
  await screenshot('attachment-video.png')
  await page.keyboard.press('Escape')
  await expect(closeViewer).toHaveCount(0)
  const beforeReload = mediaRequests
  await page.reload()
  await expect(mediaChip).toBeVisible()
  await expect(feed.getByTestId('conversation-message').filter({hasText: /^Show media/})).toHaveCount(1)
  expect(mediaRequests).toBe(beforeReload)
  await mediaChip.click()
  await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2)
  await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
  unavailable = true
  await mediaChip.click()
  await expect(page.getByRole('alert').filter({hasText: 'This media could not be loaded'})).toBeVisible()
  await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
  await feed.hover(); await page.mouse.wheel(0, -10000)
  await expect.poll(async () => await chip.count() + await openSaved.count()).toBeGreaterThan(0)
  if (await openSaved.count()) await openSaved.click()
  await chip.click()
  await finishWork()
  await expect(dock.getByText('Website ready and checked.', {exact: true})).toBeVisible()
  await expect(main.getByText('The delegated work has answered.', {exact: true})).toBeVisible()
  await peerComposer.focus()
  await expect(page.locator('#window-bar').getByText('Running', {exact: true})).toHaveCount(0)
  await screenshot('finished.png')
  await peerComposer.focus()
  await options(page)
  await page.getByRole('menuitem', {name: 'Close agent', exact: true}).click()
  await page.reload()
  await expect(dock).toHaveCount(0)
  await feed.hover(); await page.mouse.wheel(0, -10000)
  await expect.poll(async () => await chip.count() + await openSaved.count()).toBeGreaterThan(0)
  if (await openSaved.count()) await openSaved.click()
  await expect(chip).toBeVisible()
}
