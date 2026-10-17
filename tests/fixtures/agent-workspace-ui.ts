import type {Page, expect as Expect} from '../../clients/app/node_modules/@playwright/test/index.js'
import {history, startupView} from './client-navigation.ts'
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
  await expect(dock.getByRole('button',{name:'Close side panel',exact:true})).toHaveCount(1)
  // The work names itself in its pane's own bar, its card says it is open, and
  // the window bar keeps naming the conversation wherever the person types.
  await expect(dock.getByTestId('pane-title')).toHaveText('Site workshop')
  await expect(chip).toHaveAttribute('aria-current', 'true')
  await peerComposer.focus()
  await expect(page.getByTestId('window-title')).toHaveText(primaryTitle)
  // A conversation reports its work in its own progress account, not as a header state.
  await expect(page.locator('#window-bar').getByText('Running', {exact: true})).toHaveCount(0)
  await expect(dock.getByTestId('pane-bar').getByText('Running', {exact: true})).toHaveCount(0)
  await expect(dock.locator('#workspace-header')).toHaveCount(0)
  await composer.fill('Main draft remains here')
  await peerComposer.fill('Dock draft remains here')
  await expect(page.getByTestId('window-title')).toHaveText(primaryTitle)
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
  // The side panel pins nothing; the person opens the work as its own view.
  await expect(page.getByTestId('taskbar').getByRole('button', {name: 'Switch to Site workshop', exact: true})).toHaveCount(0)
  await history(page)
  await page.getByRole('button', {name: 'Open Site workshop', exact: true}).click()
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
  // A narrow window shows the thread over the conversation, which it goes back to.
  await expect(dock.getByRole('button',{name:'Close side panel',exact:true})).toHaveCount(0)
  await dock.getByRole('button',{name:'Back to conversation',exact:true}).click()
  await expect(dock).toHaveCount(0)
  await expect(composer).toHaveValue('Main draft remains here')
  await page.setViewportSize({width: 1180, height: 900})
  const openSaved = main.getByRole('button', {name: 'Open Site workshop', exact: true})
  if (await openSaved.count()) await openSaved.click()
  await chip.click()
  await expect(peerComposer).toHaveValue('Dock draft remains here')
  await peerComposer.fill('Working?'); await peerComposer.press('Enter')
  await expect(dock.getByText('Received: Working?', {exact: true})).toBeVisible()
  await composer.fill('Show file'); await composer.press('Enter')
  const later = await feed.getByTestId('conversation-message').filter({hasText: 'Show file'}).getAttribute('data-position')
  expect(Number(later)).toBeGreaterThan(publication.position)
  await feed.getByTestId('file-attachment').click()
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
  const mediaChip = feed.getByRole('button',{name:'Open original.mp4',exact:true})
  await expect(mediaChip).toBeVisible()
  await expect.poll(()=>feed.locator('video[aria-label="original.mp4"]').evaluate((node:HTMLVideoElement)=>node.readyState)).toBeGreaterThanOrEqual(2)
  expect(mediaRequests).toBeGreaterThan(0)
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
  const player = page.locator('video[aria-label="original.mp4"][controls]')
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
  await expect.poll(()=>mediaRequests).toBeGreaterThan(beforeReload)
  await mediaChip.click()
  await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2)
  await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
  unavailable = true
  await mediaChip.click()
  await expect(page.getByRole('alert').filter({hasText: 'This media could not be loaded'})).toBeVisible()
  await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
  await composer.fill('Show gallery');await composer.press('Enter')
  const gallery=feed.getByTestId('attachment-gallery').filter({has:page.getByRole('button',{name:'Open retained.mp4',exact:true})})
  await expect(gallery).toBeVisible()
  await expect(gallery.getByRole('button')).toHaveCount(3)
  await expect.poll(()=>gallery.locator('video').evaluate((node:HTMLVideoElement)=>node.readyState)).toBeGreaterThanOrEqual(2)
  await expect.poll(()=>gallery.locator('img').evaluate((node:HTMLImageElement)=>node.naturalWidth)).toBe(1)
  await gallery.getByRole('button',{name:'Open retained.mp4',exact:true}).click()
  const retainedPlayer=page.getByRole('dialog',{name:'File viewer',exact:true}).locator('video')
  await expect.poll(()=>retainedPlayer.evaluate((node:HTMLVideoElement)=>node.readyState)).toBeGreaterThanOrEqual(2)
  await retainedPlayer.evaluate(async (node:HTMLVideoElement)=>{node.muted=true;await node.play()})
  await expect.poll(()=>retainedPlayer.evaluate((node:HTMLVideoElement)=>node.currentTime)).toBeGreaterThan(0)
  const download=page.waitForEvent('download')
  await page.getByRole('button',{name:'Download file',exact:true}).click()
  expect(readFileSync((await (await download).path())!)).toEqual(video)
  await page.getByRole('button',{name:'Next attachment',exact:true}).click()
  await expect(page.getByRole('dialog',{name:'File viewer',exact:true}).locator('img')).toHaveAttribute('alt','pixel.png')
  await page.getByRole('button',{name:'Next attachment',exact:true}).click()
  await expect(page.getByText('Workspace file.',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Close viewer',exact:true}).click()
  await screenshot('attachment-gallery.png')
  await page.reload()
  await expect(gallery).toBeVisible()
  await expect.poll(()=>gallery.locator('video').evaluate((node:HTMLVideoElement)=>node.readyState)).toBeGreaterThanOrEqual(2)
  await feed.press('Home')
  await expect.poll(async () => await chip.count() + await openSaved.count()).toBeGreaterThan(0)
  if (await openSaved.count()) await openSaved.click()
  await chip.click()
  await finishWork()
  await expect(dock.getByText('Website ready and checked.', {exact: true})).toBeVisible()
  await feed.press('End')
  await expect(main.getByText('The delegated work has answered.', {exact: true})).toBeVisible()
  await peerComposer.focus()
  await expect(page.locator('#window-bar').getByText('Running', {exact: true})).toHaveCount(0)
  await screenshot('finished.png')
  // The work's own options open from its name in the pane's bar.
  await dock.getByRole('button', {name: 'Thread menu', exact: true}).click()
  await page.getByRole('menuitem', {name: 'Close agent', exact: true}).click()
  await page.reload()
  await expect(dock).toHaveCount(0)
  // A retained reading position may reopen above the last reply. Wait for the
  // list's rows before navigating, without imposing a different position.
  await expect(feed.getByTestId('conversation-message').first()).toBeVisible()
  await feed.press('Home')
  await expect.poll(async () => await chip.count() + await openSaved.count()).toBeGreaterThan(0)
  if (await openSaved.count()) await openSaved.click()
  await expect(chip).toBeVisible()
}
