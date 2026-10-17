import assert from 'node:assert/strict'
import {dirname, join} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {Locator, Page} from '../../clients/app/node_modules/@playwright/test/index.js'
import type {DesktopSession} from '../windows/session.ts'
import {builderWorkbenchServer} from '../../tests/fixtures/builder-workbench-server.ts'

type Box = Readonly<{x: number; y: number; width: number; height: number}>
// An icon is the whole face of its control, stands above the control's label
// or leads a label beside it. Its drawn glyph is centred on the control's
// centre where it is the control's centre, otherwise on its own square box.
type Placement = 'alone' | 'above' | 'beside'
export type IconCentring = Readonly<{name: string; placement: Placement; control: Box; icon: Box; ink: Box; contrast: number
  glyph: Readonly<{x: number; y: number}>; offset: Readonly<{x: number; y: number}>}>

const centre = (box: Box) => ({x: box.x + box.width / 2, y: box.y + box.height / 2})
const longAnswer = Array.from({length: 40}, (_, index) => `Paragraph ${index + 1} of a long answer, so the conversation scrolls.`).join('\n\n')

// Where each control's icon is drawn: its square box from the layout and its
// ink from one screenshot of the window, the pixels that differ from the box's
// most frequent color by over a third of the strongest difference.
async function measure(page: Page, controls: readonly (readonly [string, Locator, Placement])[]): Promise<IconCentring[]> {
  const boxes = []
  for (const [name, control, placement] of controls) boxes.push({name, placement, ...await control.evaluate(element => {
    const rect = (node: Element) => {const {x, y, width, height} = node.getBoundingClientRect(); return {x, y, width, height}}
    const icon = [...element.querySelectorAll('*')].find(node => getComputedStyle(node).fontFamily.includes('lucide') && /^[-]$/u.test(node.textContent ?? ''))
    if (!icon) throw new Error('The control draws no icon')
    return {control: rect(element), icon: rect(icon)}
  })})
  const shot = (await page.screenshot()).toString('base64')
  const inks = await page.evaluate(async ({shot, regions}) => {
    const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + shot)).blob())
    const canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const scale = image.width / innerWidth
    return regions.map(({x, y, width, height}) => {
      const left = Math.floor(x * scale), top = Math.floor(y * scale)
      const columns = Math.ceil((x + width) * scale) - left, rows = Math.ceil((y + height) * scale) - top
      const data = context.getImageData(left, top, columns, rows).data, counts = new Map<number, number>()
      for (let index = 0; index < data.length; index += 4) {
        const key = data[index]! << 16 | data[index + 1]! << 8 | data[index + 2]!
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      const key = [...counts].sort((a, b) => b[1] - a[1])[0]![0], ground = [key >> 16 & 255, key >> 8 & 255, key & 255]
      const difference = (index: number) => Math.max(...[0, 1, 2].map(channel => Math.abs(data[index + channel]! - ground[channel]!)))
      let contrast = 0
      for (let index = 0; index < data.length; index += 4) contrast = Math.max(contrast, difference(index))
      let first = columns, last = -1, high = rows, low = -1
      for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) if (difference((row * columns + column) * 4) * 3 > contrast) {
        first = Math.min(first, column); last = Math.max(last, column); high = Math.min(high, row); low = Math.max(low, row)
      }
      return {contrast, ink: {x: (left + first) / scale, y: (top + high) / scale, width: (last - first + 1) / scale, height: (low - high + 1) / scale}}
    })
  }, {shot, regions: boxes.map(box => box.icon)})
  return boxes.map((box, index) => {
    const {ink, contrast} = inks[index]!, drawn = centre(ink), icon = centre(box.icon), control = centre(box.control)
    return {...box, ink, contrast, glyph: {x: drawn.x - icon.x, y: drawn.y - icon.y},
      offset: {x: drawn.x - (box.placement === 'beside' ? icon.x : control.x), y: drawn.y - (box.placement === 'alone' ? control.y : icon.y)}}
  })
}

export default async function run(session: DesktopSession) {
  assert.equal(process.platform, 'win32')
  const packaged = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/code/javascript.ts')).href)
  const runtime = new packaged.JavaScript()
  const f = await builderWorkbenchServer(new URL(session.page.url()).origin, runtime,
    {conversation: text => text.startsWith('Create and install') ? undefined : {answer: text === 'Write a long answer.' ? longAnswer : 'Noted.'}})
  const errors: string[] = []
  session.page.on('pageerror', error => errors.push(error.message))
  const shot = async (name: string) => session.evidence.save(name, await session.page.screenshot(), 'image/png')
  const icons: IconCentring[] = []
  try {
    await session.connectRemote(f.connection)
    const {page, expect} = session
    await page.setViewportSize({width: 1400, height: 900})
    const main = page.locator('#workspace-main:visible'), panel = page.locator('#workspace-dock:visible')
    const composer = main.getByRole('textbox', {name: 'Message', exact: true}), taskbar = page.getByTestId('taskbar')
    const button = (scope: Locator | Page, name: string) => scope.getByRole('button', {name, exact: true})
    await expect(composer).toBeEditable()

    // The taskbar and the composer: a glyph above its label, the attach and send buttons.
    await composer.fill('Unsent draft')
    await expect(button(main, 'Send')).toBeEnabled()
    icons.push(...await measure(page, [['Home', button(taskbar, 'Home'), 'above'], ['Attach files', button(main, 'Attach files'), 'alone'],
      ['Send', button(main, 'Send'), 'alone']]))

    // Attachments in the draft: a picture's round remove button and a file card's.
    const picture = Buffer.from(await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(96, 64), context = canvas.getContext('2d')!
      context.fillStyle = '#202020'; context.fillRect(0, 0, 96, 64)
      return [...new Uint8Array(await (await canvas.convertToBlob({type: 'image/png'})).arrayBuffer())]
    }))
    const picker = page.waitForEvent('filechooser')
    await button(main, 'Attach files').click()
    await (await picker).setFiles([{name: 'picture.png', mimeType: 'image/png', buffer: picture}, {name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes')}])
    await expect(button(main, 'Remove notes.txt')).toBeVisible()
    await expect.poll(() => main.locator('img[alt="picture.png"]').evaluate(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth)).toBe(96)
    icons.push(...await measure(page, [['Remove picture.png', button(main, 'Remove picture.png'), 'alone'], ['Remove notes.txt', button(main, 'Remove notes.txt'), 'alone']]))
    await shot('composer.png')
    await button(main, 'Remove picture.png').click()
    await button(main, 'Remove notes.txt').click()
    await expect(button(main, 'Remove notes.txt')).toHaveCount(0)

    // A turn at work, and the dock's toolbar once its site is served.
    await composer.fill('Create and install a sample site that shows its name.')
    await composer.press('Enter')
    await button(page, 'Sample site').click({timeout: 60000})
    await expect(panel.getByRole('tab', {name: 'Sample site', exact: true})).toHaveAttribute('aria-selected', 'true')
    await expect(button(main, 'Stop response')).toBeVisible()
    icons.push(...await measure(page, [['Stop response', button(main, 'Stop response'), 'alone'], ['Files', button(panel, 'Files'), 'alone'],
      ['Comment on an area', button(panel, 'Comment on an area'), 'alone']]))
    await shot('toolbar.png')
    f.releaseVerification()
    await session.wait(async () => f.installs().length, count => count === 1)
    await expect(button(main, 'Stop response')).toHaveCount(0, {timeout: 120000})

    // The comment dialog of an area of the preview: its send and cancel buttons.
    const site = panel.frameLocator('iframe[title="Sample site"]')
    await expect(site.getByRole('heading', {name: 'Sample site', exact: true})).toBeVisible({timeout: 60000})
    const preview = (await panel.locator('iframe[title="Sample site"]').boundingBox())!
    await button(panel, 'Comment on an area').click()
    await expect(panel.getByTestId('area-selection')).toBeVisible()
    const from = {x: Math.round(preview.x) + 40, y: Math.round(preview.y) + 30}
    await page.mouse.move(from.x, from.y); await page.mouse.down()
    for (let step = 1; step <= 10; step++) await page.mouse.move(from.x + 16 * step, from.y + 10 * step)
    await page.mouse.up()
    const dialog = page.getByRole('dialog', {name: 'Comment on selection', exact: true})
    await expect(dialog).toBeVisible()
    await page.keyboard.type('Centre this')
    await expect(button(dialog, 'Send')).toBeEnabled()
    icons.push(...await measure(page, [['Comment Send', button(dialog, 'Send'), 'alone'], ['Comment Cancel', button(dialog, 'Cancel'), 'alone']]))
    await shot('comment.png')
    await button(dialog, 'Cancel').click()
    await expect(dialog).toBeHidden()

    // A conversation longer than the window: away from its end, the latest messages are one button away.
    await composer.fill('Write a long answer.')
    await composer.press('Enter')
    await button(main, 'Show full answer').click({timeout: 30000})
    await expect(main.getByText('Paragraph 40 of a long answer, so the conversation scrolls.', {exact: true})).toBeAttached()
    const feed = (await main.boundingBox())!
    await page.mouse.move(feed.x + feed.width / 2, feed.y + feed.height / 3)
    await page.mouse.wheel(0, -4000)
    await expect(button(main, 'Latest messages')).toBeVisible()
    icons.push(...await measure(page, [['Latest messages', button(main, 'Latest messages'), 'alone']]))
    await shot('latest.png')

    // A menu's entries lead their labels with an icon.
    await button(page, 'Agent menu').click()
    const menu = page.getByRole('menu', {name: 'Agent options', exact: true})
    await expect(menu).toBeVisible()
    const entries = menu.locator('[role^="menuitem"]')
    const labels = (await entries.evaluateAll(items => items.map(item => item.getAttribute('aria-label') ?? ''))).slice(0, 3)
    icons.push(...await measure(page, labels.map((label, index) => [`Menu ${label}`, entries.nth(index), 'beside'] as const)))
    await shot('menu.png')
    await page.keyboard.press('Escape')

    const result = {icons, errors}
    await session.evidence.json('result', result)
    const off = icons.filter(icon => Math.abs(icon.offset.x) > 1 || Math.abs(icon.offset.y) > 1)
    assert.deepEqual(off.map(icon => `${icon.name} ${icon.offset.x.toFixed(2)},${icon.offset.y.toFixed(2)}`), [], 'Every icon is drawn at the centre of its box')
    assert.deepEqual(errors, [])
  } finally {
    try {
      if (icons.length) await session.evidence.json('icons', icons)
      await session.evidence.save('icon-centering-history.bundle', await f.machine.export(), 'application/json')
      await session.capture()
    } finally {await session.close(); await f.close(); await runtime.close()}
  }
}
