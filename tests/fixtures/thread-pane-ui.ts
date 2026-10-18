import type {Page, Locator, expect as Expect} from '../../clients/app/node_modules/@playwright/test/index.js'
import {settings} from './client-navigation.ts'

// A screenshot's most frequent color and the share of its pixels within a few levels of it.
const dominant = (page: Page, png: Buffer) => page.evaluate(async bytes => {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], {type: 'image/png'}))
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
  context.drawImage(bitmap, 0, 0)
  const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data, counts = new Map<number, number>()
  for (let index = 0; index < data.length; index += 4) {
    const key = data[index]! << 16 | data[index + 1]! << 8 | data[index + 2]!
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const [top] = [...counts].sort((a, b) => b[1] - a[1])[0]!, color = [top >> 16 & 255, top >> 8 & 255, top & 255]
  let near = 0
  for (let index = 0; index < data.length; index += 4) if (color.every((value, channel) => Math.abs(data[index + channel]! - value) <= 6)) near++
  return {color, share: near / (data.length / 4)}
}, [...png])
const oneColor = async (page: Page, png: Buffer) => (await dominant(page, png)).share
const sameColor = async (page: Page, a: Buffer, b: Buffer) => {
  const [first, second] = await Promise.all([dominant(page, a), dominant(page, b)])
  return first.color.every((value, channel) => Math.abs(value - second.color[channel]!) <= 6)
}

// A thread opens beside the conversation as in a chat app: its card names the
// agent, the request and the thread's state; the pane reaches the window's top
// edge and shows the thread exactly as the main chat is shown; a thread opened
// from a thread takes its place with a way back; a narrow window shows the
// thread over the conversation.
export async function threadPaneUI(page: Page, expect: typeof Expect, release: () => Promise<void>, screenshot: (name: string) => Promise<unknown>,
  ended: (title: string) => Promise<void>) {
  const main = page.locator('#workspace-main:visible').first(), dock = page.locator('#workspace-dock:visible').first()
  const composer = main.getByRole('textbox', {name: 'Message', exact: true}), feed = main.getByTestId('conversation-history')
  const box = async (locator: Locator) => (await locator.boundingBox())!
  // The first painted background behind a node, as the person sees it.
  const ground = (locator: Locator) => locator.evaluate(node => {
    for (let item: Element | null = node; item; item = item.parentElement) {
      const color = getComputedStyle(item).backgroundColor
      if (color !== 'rgba(0, 0, 0, 0)') return color
    }
    return ''
  })
  // The window as it opens: emulating a wider page than the window would
  // misplace the system's window buttons against the bars.
  const {width, height} = await page.evaluate(() => ({width: innerWidth, height: innerHeight}))
  expect(width, 'A window wide enough to show a thread beside the conversation').toBeGreaterThanOrEqual(900)
  await composer.fill('Plan a weekend in Lisbon')
  await composer.press('Enter')
  const chip = feed.getByTestId('thread-card').filter({hasText: 'Trip planner'}), status = chip.getByTestId('thread-card-status')
  await expect(chip).toContainText('Trip planner')
  await expect(chip).toContainText('Plan a weekend in Lisbon')
  await expect(status).toHaveText('Working')
  await expect(chip).not.toHaveAttribute('aria-current', 'true')
  await expect(feed.getByText('Opened Trip planner for this request.', {exact: true})).toBeVisible()
  await screenshot('thread-card.png')

  await chip.click()
  const pane = dock.getByTestId('pane-bar'), thread = dock.getByTestId('conversation-history')
  const threadComposer = dock.getByRole('textbox', {name: 'Message', exact: true})
  await expect(dock.getByTestId('pane-title')).toHaveText('Trip planner')
  await expect(pane.getByText('Working', {exact: true})).toBeVisible()
  await expect(dock.getByText('Comparing option 8 for the weekend.', {exact: true})).toBeVisible()
  await expect(chip).toHaveAttribute('aria-current', 'true')
  // The window bar keeps naming the conversation and ends where the pane begins.
  await expect(page.getByTestId('window-title')).toHaveText('Home')
  // Each names its own options: the conversation in the window bar, the thread in its pane.
  await expect(page.getByRole('button', {name: 'Agent menu', exact: true})).toContainText('Home')
  await expect(dock.getByRole('button', {name: 'Thread menu', exact: true})).toContainText('Trip planner')
  const [panel, history, own, bar] = await Promise.all([box(dock), box(thread), box(feed), box(page.locator('#window-bar'))])
  expect(panel.y, 'The thread pane reaches the window top').toBe(0)
  expect(history.y, 'The thread feed starts at the top edge, as the conversation feed does').toBe(own.y)
  expect(Math.round(history.y + history.height), 'Both feeds end at the same edge').toBe(Math.round(own.y + own.height))
  expect(bar.x + bar.width).toBeLessThanOrEqual(panel.x + 1)
  // Its own controls keep clear of the system's window buttons over its corner.
  const area = await page.evaluate(() => {
    const overlay = (navigator as Navigator & {windowControlsOverlay?: {visible: boolean; getTitlebarAreaRect(): DOMRect}}).windowControlsOverlay
    return overlay?.visible ? overlay.getTitlebarAreaRect().toJSON() as DOMRect : undefined
  })
  const close = await box(dock.getByRole('button', {name: 'Close side panel', exact: true}))
  if (area) expect(close.x + close.width).toBeLessThanOrEqual(area.x + area.width)
  expect((await box(dock.getByTestId('pane-title'))).width, 'The thread keeps its name beside the window buttons').toBeGreaterThan(60)
  // The thread is drawn by the conversation's own feed, messages and composer.
  for (const id of ['conversation-message', 'message-bubble']) {
    expect(await thread.getByTestId(id).count(), id).toBeGreaterThan(0)
    expect(await feed.getByTestId(id).count(), id).toBeGreaterThan(0)
  }
  expect(await ground(thread)).toBe(await ground(feed))
  expect(Math.round((await box(threadComposer)).height)).toBe(Math.round((await box(composer)).height))

  await threadComposer.fill('Add a museum day')
  await threadComposer.press('Enter')
  await expect(dock.getByText('Received: Add a museum day', {exact: true})).toBeVisible()
  await release()
  await expect(dock.getByText('Itinerary ready: Alfama on Saturday, Belém on Sunday.', {exact: true})).toBeVisible()
  await expect(pane.getByText('Ready', {exact: true})).toBeVisible()
  await expect(status).toHaveText('Ready', {timeout: 30000})
  // Messages scrolled under the pane's bar fade out beneath it, in every style
  // and theme: beside its name and state the bar shows one color, not the text.
  const legible = async (look: string) => {
    expect(await thread.evaluate(node => [...node.querySelectorAll('[data-testid="message-bubble"]')]
      .some(row => {const rect = row.getBoundingClientRect(); return rect.top < 36 && rect.bottom > 12})), `${look}: a message lies under the bar`).toBe(true)
    const state = await box(pane.getByRole('status')), shut = await box(dock.getByRole('button', {name: 'Close side panel', exact: true}))
    const left = state.x + state.width + 6, clip = {x: left, y: state.y - 4, width: shut.x - 6 - left, height: state.height + 8}
    expect(clip.width, look).toBeGreaterThan(24)
    expect(await oneColor(page, await page.screenshot({clip})), `${look}: scrolled messages show through the bar`).toBeGreaterThanOrEqual(0.98)
    // The window bar beside it lies over the same ground, without a band of its own.
    const menu = await box(page.getByRole('button', {name: 'Agent menu', exact: true})), windowBar = await box(page.locator('#window-bar'))
    const beside = {x: menu.x + menu.width + 12, y: clip.y, width: windowBar.x + windowBar.width - 12 - (menu.x + menu.width + 12), height: clip.height}
    const [paneColor, barColor] = await Promise.all([page.screenshot({clip: {...clip, width: 4}}), page.screenshot({clip: {...beside, width: 4}})])
    expect(await oneColor(page, await page.screenshot({clip: beside})), `${look}: the window bar shows one color`).toBeGreaterThanOrEqual(0.98)
    expect(await sameColor(page, paneColor, barColor), `${look}: both bars lie over one ground`).toBe(true)
  }
  await legible('Berry light')
  await screenshot('thread-pane.png')
  for (const [style, theme] of [['Minimalism', 'Light'], ['Minimalism', 'Dark'], ['Berry', 'Dark'], ['Berry', 'Light']] as const) {
    await settings(page)
    await page.getByRole('button', {name: style, exact: true}).click()
    await page.getByRole('button', {name: theme, exact: true}).click()
    await page.getByRole('button', {name: 'Home', exact: true}).click()
    await expect(dock.getByTestId('pane-title')).toHaveText('Trip planner')
    await expect(dock.getByText('Itinerary ready: Alfama on Saturday, Belém on Sunday.', {exact: true})).toBeVisible()
    await legible(`${style} ${theme.toLowerCase()}`)
    if (style !== 'Berry' || theme !== 'Light') await screenshot(`thread-pane-${style.toLowerCase()}-${theme.toLowerCase()}.png`)
  }

  // A thread the thread starts opens in its place, with the way back.
  await threadComposer.fill('Ask the researcher')
  await threadComposer.press('Enter')
  const nested = thread.getByTestId('thread-card').filter({hasText: 'Researcher'})
  await expect(nested).toContainText('Ask the researcher')
  await nested.click()
  await expect(dock.getByTestId('pane-title')).toHaveText('Researcher')
  await expect(dock.getByText('Museums open at 10:00.', {exact: true})).toBeVisible()
  await expect(chip).toHaveAttribute('aria-current', 'true')
  await screenshot('thread-nested.png')
  await dock.getByRole('button', {name: 'Back to previous thread', exact: true}).click()
  await expect(dock.getByTestId('pane-title')).toHaveText('Trip planner')
  await expect(dock.getByRole('button', {name: 'Back to previous thread', exact: true})).toHaveCount(0)
  await expect(dock.getByText('Received: Add a museum day', {exact: true})).toBeVisible()

  // The thread's menu is the thread's own, not its agent's: closing its panel
  // leaves it working, and stopping it is named so and asks first. The trip
  // planner runs as its own session, so stopping it ends that session.
  await dock.getByRole('button', {name: 'Thread menu', exact: true}).click()
  const options = page.getByRole('menu', {name: 'Thread options', exact: true})
  await expect(options.getByRole('menuitemcheckbox', {name: 'Activity', exact: true})).toBeVisible()
  for (const name of ['Close panel', 'End session…']) await expect(options.getByRole('menuitem', {name, exact: true})).toBeVisible()
  for (const name of ['New conversation', 'Agent settings', 'Session settings', 'Save agent shortcut', 'Close agent', 'Close thread', 'Close session'])
    await expect(options.getByRole('menuitem', {name, exact: true})).toHaveCount(0)
  await options.getByRole('menuitem', {name: 'End session…', exact: true}).click()
  await expect(page.getByText('Trip planner and every thread of this session stop now.', {exact: false})).toBeVisible()
  await screenshot('thread-stop.png')
  await page.getByRole('button', {name: 'Close end this session', exact: true}).click()
  await expect(page.getByRole('button', {name: 'End session', exact: true})).toHaveCount(0)
  await expect(pane.getByText('Ready', {exact: true})).toBeVisible()

  // The conversation stays usable beside its thread, and closing returns to it alone.
  await composer.fill('Is the thread still open?')
  await composer.press('Enter')
  await expect(feed.getByText('Received: Is the thread still open?', {exact: true})).toBeVisible()
  await dock.getByRole('button', {name: 'Close side panel', exact: true}).click()
  await expect(dock).toHaveCount(0)
  await expect(chip).not.toHaveAttribute('aria-current', 'true')
  expect(Math.round((await box(page.locator('#window-bar'))).width)).toBe(width)

  // A narrow window shows the thread over the conversation, which it goes back to.
  await page.setViewportSize({width: 640, height: 860})
  await composer.fill('Unsent while reading the thread')
  await chip.click()
  await expect(dock.getByTestId('pane-title')).toHaveText('Trip planner')
  await expect(page.locator('#window-bar')).toBeHidden()
  const covering = await box(dock)
  expect([covering.x, covering.y, Math.round(covering.width)]).toEqual([0, 0, 640])
  await expect(dock.getByRole('button', {name: 'Close side panel', exact: true})).toHaveCount(0)
  await expect(thread.getByTestId('thread-card').filter({hasText: 'Researcher'})).toBeVisible()
  await screenshot('thread-pane-narrow.png')
  await dock.getByRole('button', {name: 'Back to conversation', exact: true}).click()
  await expect(dock).toHaveCount(0)
  await expect(composer).toHaveValue('Unsent while reading the thread')
  await page.setViewportSize({width, height})

  // Stopping, once confirmed, ends the thread; the conversation shows how it
  // ended by its name, never the machine's account of the cancellation.
  await chip.click()
  await dock.getByRole('button', {name: 'Thread menu', exact: true}).click()
  await page.getByRole('menu', {name: 'Thread options', exact: true}).getByRole('menuitem', {name: 'End session…', exact: true}).click()
  await page.getByRole('button', {name: 'End session', exact: true}).click()
  await expect(status).toHaveText('Closed', {timeout: 30000})
  await dock.getByRole('button', {name: 'Close side panel', exact: true}).click()
  // Its end is its state, which its card shows: nothing repeats it below, and
  // the machine's account of the cancellation stays out of the conversation.
  // A reply sent after the notice shows the notice has reached the client.
  await ended('Trip planner')
  await composer.fill('After the planner ended')
  await composer.press('Enter')
  await expect(feed.getByText('Received: After the planner ended', {exact: true})).toBeVisible()
  await expect(status).toHaveText('Closed')
  await expect(feed.getByTestId('thread-answer')).toHaveCount(0)
  await expect(feed.getByText(/external effects may remain unresolved|Stopped/)).toHaveCount(0)
  await screenshot('thread-stopped.png')
}
