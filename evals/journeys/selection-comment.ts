import assert from 'node:assert/strict'
import {dirname, join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {crc32, deflateSync} from 'node:zlib'
import {writeFileSync} from 'node:fs'
import type {Locator, Page} from '../../clients/app/node_modules/@playwright/test/index.js'
import type {DesktopSession} from '../windows/session.ts'
import {Api} from '../../clients/shared/api.ts'
import {dragPointer} from '../windows/pointer.ts'
import {builderWorkbenchServer} from '../../tests/fixtures/builder-workbench-server.ts'

// The served page holds one block of a known color to select an area of.
const swatch = [30, 144, 255] as const
const page = '<!doctype html>\n<html lang="en">\n<head><title>Sample site</title>\n'
  + '<style>body{margin:0;padding:24px;font-family:sans-serif}#swatch{width:360px;height:240px;background:rgb(30 144 255)}</style></head>\n'
  + '<body><h1>Sample site</h1>\n<div id="swatch"></div><img id="mark" src="mark.png" alt="Mark" width="96" height="64"></body>\n</html>\n'

// The image the site serves beside its page: 96 by 64 pixels of one green, as a PNG.
function solidPng(width: number, height: number, [red, green, blue]: readonly [number, number, number]) {
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]), framed = Buffer.alloc(body.length + 8)
    framed.writeUInt32BE(data.length, 0); body.copy(framed, 4); framed.writeUInt32BE(crc32(body), body.length + 4)
    return framed
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({length: width}, () => [red, green, blue]).flat())])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({length: height}, () => row)))), chunk('IEND', Buffer.alloc(0))])
}
const mark = solidPng(96, 64, [46, 160, 67])

// The pointer drags as a person does, in steps.
async function drag(target: Page, from: {x: number; y: number}, to: {x: number; y: number}) {
  await target.mouse.move(from.x, from.y); await target.mouse.down()
  for (let step = 1; step <= 10; step++) await target.mouse.move(from.x + (to.x - from.x) * step / 10, from.y + (to.y - from.y) * step / 10)
  await target.mouse.up()
}

// The most frequent color of a PNG and the share of pixels within 6 of it.
async function colors(target: Page, raw: string) {
  return target.evaluate(async raw => {
    const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + raw)).blob())
    const canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const data = context.getImageData(0, 0, image.width, image.height).data, counts = new Map<number, number>()
    for (let index = 0; index < data.length; index += 4) {
      const key = data[index]! << 16 | data[index + 1]! << 8 | data[index + 2]!
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const key = [...counts].sort((a, b) => b[1] - a[1])[0]![0], mode = [key >> 16 & 255, key >> 8 & 255, key & 255]
    let near = 0
    for (let index = 0; index < data.length; index += 4)
      if (Math.abs(data[index]! - mode[0]!) <= 6 && Math.abs(data[index + 1]! - mode[1]!) <= 6 && Math.abs(data[index + 2]! - mode[2]!) <= 6) near++
    return {width: image.width, height: image.height, mode, share: near / (data.length / 4)}
  }, raw)
}

// The dialog adjoins the selection's frame on one side: no gap, the frame's
// border shared, square corners on that side and the app's radius on the other.
async function adjoins(target: Page, side: 'top' | 'bottom') {
  const found = await target.evaluate(side => {
    const dialog = document.querySelector('[data-testid="selection-comment"]')!, frame = [...document.querySelectorAll('[data-testid="selection-frame"]')].at(-1)!
    const box = dialog.getBoundingClientRect(), edge = frame.getBoundingClientRect(), style = getComputedStyle(dialog), lines = getComputedStyle(frame)
    const corners = (vertical: 'Top' | 'Bottom') => [style.getPropertyValue(`border-${vertical.toLowerCase()}-left-radius`), style.getPropertyValue(`border-${vertical.toLowerCase()}-right-radius`)]
    return {side: dialog.getAttribute('data-side'), gap: side === 'top' ? box.top - (edge.bottom - 2) : edge.top + 2 - box.bottom,
      square: corners(side === 'top' ? 'Top' : 'Bottom'), round: corners(side === 'top' ? 'Bottom' : 'Top'),
      border: [style.borderTopWidth, style.borderTopColor], frame: [lines.borderTopWidth, lines.borderTopColor]}
  }, side)
  assert.equal(found.side, side, JSON.stringify(found))
  assert.ok(Math.abs(found.gap) <= 1, JSON.stringify(found))
  assert.deepEqual(found.square, ['0px', '0px'], JSON.stringify(found))
  assert.deepEqual(found.round, ['12px', '12px'], JSON.stringify(found))
  assert.deepEqual(found.border, found.frame, JSON.stringify(found))
}

// The frame stays on the marked text as its scroller moves it, and the dialog
// still adjoins the frame: scrolling neither leaves the frame behind nor
// detaches the comment from what it is about. The frame and its field are the
// content's own, inside its scroller, so the app's bars and composer cover them
// as they cover the text.
async function follows(target: Page) {
  const moved = await target.evaluate(async () => {
    const range = [...CSS.highlights.get('berry-comment')! as unknown as Iterable<Range>][0]!
    const frame = () => [...document.querySelectorAll('[data-testid="selection-frame"]')].at(-1)!.getBoundingClientRect().top
    let scroller = range.commonAncestorContainer.parentElement
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement
    if (!scroller) throw new Error('The marked text has no scroller')
    const element = [...document.querySelectorAll('[data-testid="selection-frame"]')].at(-1)!, field = document.querySelector('[data-testid="selection-comment"]')!
    const inContent = scroller.contains(element) && scroller.contains(field) && !element.closest('[data-testid="selection-comment"]')
    const before = {text: range.getBoundingClientRect().top, frame: frame()}, start = scroller.scrollTop
    scroller.scrollTop = start - 40
    if (scroller.scrollTop === start) scroller.scrollTop = start + 40
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return {inContent, before, after: {text: range.getBoundingClientRect().top, frame: frame()}}
  })
  assert.ok(moved.inContent, 'The frame and its field lie in the selected content, beneath the app\'s interface')
  const delta = moved.after.text - moved.before.text
  assert.ok(Math.abs(delta) >= 20, `The marked text scrolled: ${JSON.stringify(moved)}`)
  assert.ok(Math.abs(moved.after.frame - moved.before.frame - delta) <= 1, `The frame moved with the text: ${JSON.stringify(moved)}`)
  const side = await target.getByTestId('selection-comment').getAttribute('data-side')
  await adjoins(target, side as 'top' | 'bottom')
}

// Drags across exactly the text of one text node, from its first character to its last.
async function selectText(target: Page, scope: Locator, text: string) {
  const box = await scope.evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let found: Text | undefined
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent === text) found = node as Text
    if (!found) throw new Error('The text to select is not shown: ' + text)
    // The text is brought into view first, as a person scrolls to what they select.
    found.parentElement!.scrollIntoView({block: 'center'})
    const range = document.createRange()
    range.selectNodeContents(found)
    const rect = range.getBoundingClientRect()
    return {left: rect.left, right: rect.right, y: rect.top + rect.height / 2}
  }, text)
  await drag(target, {x: box.left + 1, y: box.y}, {x: box.right - 1, y: box.y})
}

// Where a part of a sent message came from, as History keeps it: the W3C Web
// Annotation specific resources under the annotation context of its A2A metadata.
type Selector = {type: string; value?: string; exact?: string; start?: number; end?: number; refinedBy?: Selector}
type Resource = {type: string; source: {type: string; uri: string; name: string; mimeType?: string}; selector?: Selector | Selector[]}
type Sent = {parts: {text?: string; mediaType?: string; filename?: string; raw?: string; metadata?: Record<string, unknown>}[]}
function sourcesOf(part: Sent['parts'][number]): Resource[] {
  const resources = part.metadata?.['http://www.w3.org/ns/anno.jsonld'] as Resource[] | undefined
  assert.ok(Array.isArray(resources) && resources.length > 0, `The part states where it came from: ${JSON.stringify(part.metadata)}`)
  assert.ok(resources.every(item => item.type === 'SpecificResource' && item.source.type === 'resource_link'))
  return resources
}
// Each source as its address and selectors: the site's own address written
// <site>/, a workspace file by its path, a message as <message>.
function targetsOf(resources: Resource[], site: string): string[] {
  const selector = (item: Selector): string => `${item.type}(${item.value ?? item.exact ?? `${item.start},${item.end}`})${item.refinedBy ? '>' + selector(item.refinedBy) : ''}`
  const address = (uri: string) => {
    if (!uri.startsWith('berry://open/')) return uri.replace(site, '<site>/')
    const url = new URL(uri)
    return url.pathname === '/file' ? url.searchParams.get('id')! : `<${url.pathname.slice(1)}>`
  }
  return resources.map(item => [address(item.source.uri), ...[item.selector ?? []].flat().map(selector)].join(' '))
}

export default async function run(session: DesktopSession) {
  assert.equal(process.platform, 'win32')
  const packaged = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/code/javascript.ts')).href)
  const runtime = new packaged.JavaScript()
  // Later messages, the comments, are answered briefly; the build is scripted as in the workbench.
  const f = await builderWorkbenchServer(new URL(session.page.url()).origin, runtime,
    {page, files: {'mark.png': {mimeType: 'image/png', bytes: mark}}, conversation: text => text.startsWith('Create and install') ? undefined : {answer: 'Noted.'}})
  const errors: string[] = []
  session.page.on('pageerror', error => errors.push(error.message))
  const shot = async (name: string) => session.evidence.save(name, await session.page.screenshot({fullPage: true}), 'image/png')
  // Every change of the windows' shown, minimized and focused state, as evidence
  // of the window a capture saw: [id, visible, minimized, focused].
  const samples: unknown[] = [], gestures: unknown[] = []
  let sampling = true
  const sampler = (async () => {
    let last = ''
    while (sampling) {
      try {
        const value = JSON.stringify(await session.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().map((item: any) => [item.id, item.isVisible(), item.isMinimized(), item.isFocused()])))
        if (value !== last) {samples.push({at: new Date().toISOString(), value}); last = value}
      } catch (error) {samples.push({at: new Date().toISOString(), error: String(error)}); break}
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  })()
  try {
    await session.connectRemote(f.connection)
    const {page: window, expect} = session
    // The window itself has the size the journey lays out, so page and screen coordinates agree.
    await session.app.evaluate(({BrowserWindow}) => {
      const item = BrowserWindow.getAllWindows().find((window: any) => window.webContents.getURL().startsWith('http'))! as any
      if (item.isMinimized()) item.restore()
      item.setContentBounds({x: 40, y: 40, width: 1400, height: 900})
    })
    await expect.poll(() => window.evaluate(() => [innerWidth, innerHeight])).toEqual([1400, 900])
    const api = new Api(f.connection, fetch)
    const main = window.locator('#workspace-main:visible'), panel = window.locator('#workspace-dock:visible')
    const composer = main.getByRole('textbox', {name: 'Message', exact: true})
    const dialog = window.getByRole('dialog', {name: 'Comment on selection', exact: true})
    // The comment field holds the focus as soon as the dialog appears.
    const focused = () => window.evaluate(() => document.activeElement?.closest('[data-testid="selection-comment"]') ? document.activeElement.getAttribute('aria-label') : null)
    // A person types once the dialog is on screen. Keys sent within milliseconds
    // of its focus once landed before the caret settled, the first one last:
    // "hy noted?W". Typing waits for the dialog's painted frame.
    const presented = async () => {
      await expect(dialog).toBeVisible()
      assert.equal(await focused(), 'Comment')
      await window.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    }
    await expect(composer).toBeVisible()
    await composer.fill('Create and install a sample site that shows its name.')
    await composer.press('Enter')
    // The served candidate names the panel while the work runs; it is opened before the work finishes.
    await window.getByRole('button', {name: 'Sample site', exact: true}).click({timeout: 60000})
    await expect(panel.getByRole('tab', {name: 'Sample site', exact: true})).toHaveAttribute('aria-selected', 'true')
    f.releaseVerification()
    const site = panel.frameLocator('iframe[title="Sample site"]')
    await expect(site.getByRole('heading', {name: 'Sample site', exact: true})).toBeVisible({timeout: 60000})
    // Comments are made once the build is installed and done; the composer's rules decide while it works.
    await session.wait(async () => f.installs().length, count => count === 1)
    await expect(main.getByRole('button', {name: 'Stop response', exact: true})).toHaveCount(0, {timeout: 120000})
    const thread = (await window.getByTestId('agent-workspace').first().getAttribute('data-thread-id'))!
    const inputs = async () => {
      const records = []
      let history = await api.history(thread, session.signal, {after: 0})
      records.push(...history.records)
      while (history.more) {history = await api.history(thread, session.signal, {after: history.cursor}); records.push(...history.records)}
      return records.filter(record => record.direction === 'input' && record.kind === 'message').map(record => record.content)
    }
    const before = (await inputs()).length
    await composer.fill('Unsent draft')

    // An area of the preview: the tool shades the view, the drag frames the area,
    // and the comment is sent with a picture of exactly that area.
    const block = (await site.locator('#swatch').boundingBox())!
    await panel.getByRole('button', {name: 'Comment on an area', exact: true}).click()
    const layer = panel.getByTestId('area-selection')
    await expect(layer).toBeVisible()
    const from = {x: Math.round(block.x) + 40, y: Math.round(block.y) + 30}
    await window.mouse.move(from.x, from.y); await window.mouse.down()
    for (let step = 1; step <= 10; step++) await window.mouse.move(from.x + 16 * step, from.y + 10 * step)
    await shot('area-selection.png')
    await window.mouse.up()
    await presented()
    await adjoins(window, 'top')
    await window.keyboard.type('Darken this blue')
    await window.keyboard.press('Shift+Enter')
    await window.keyboard.type('and round its corners')
    await shot('area-dialog.png')
    await window.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    await expect(layer).toHaveCount(0)
    const areaText = 'Darken this blue\nand round its corners'
    const sent = await session.wait(inputs, values => values.length === before + 1)
    // The picture of the area comes first, then the comment the person typed.
    const area = sent.at(-1) as Sent
    assert.equal(area.parts.length, 2)
    // The agent is told where the area is: on the page, in its CSS pixels, over its block.
    const siteUrl = await site.locator('body').evaluate(() => location.href)
    const frameBox = (await panel.locator('iframe[title="Sample site"]').boundingBox())!
    const sources: Record<string, string[][]> = {}
    sources.area = [targetsOf(sourcesOf(area.parts[0]!), siteUrl)]
    assert.deepEqual(sources.area, [[`<site>/ FragmentSelector(xywh=${Math.round(from.x - frameBox.x)},${Math.round(from.y - frameBox.y)},160,100)`, '<site>/ CssSelector(#swatch)']])
    assert.equal(area.parts[0]!.mediaType, 'image/png')
    assert.equal(area.parts[0]!.filename, 'selection.png')
    assert.deepEqual(area.parts[1], {text: areaText})
    const bubble = main.getByTestId('message-bubble').filter({hasText: 'Darken this blue'})
    await expect(bubble).toHaveCount(1)
    await expect(main.getByTestId('attachment-gallery').last().locator('img')).toHaveCount(1)
    // The picture is the selected area at the display's own scale, which the
    // window's page may not report while it is driven, and it holds only the block's color.
    const display = await session.app.evaluate(({BrowserWindow, screen}) => {
      // The window showing the app, whether or not someone minimized it meanwhile.
      const shown = BrowserWindow.getAllWindows().find((item: any) => item.webContents.getURL().startsWith('http'))!
      return {scale: screen.getDisplayMatching(shown.getBounds()).scaleFactor, zoom: shown.webContents.getZoomFactor()}
    })
    const ratio = display.scale * display.zoom, pixels = await colors(window, area.parts[0]!.raw!)
    assert.ok(Math.abs(pixels.width - 160 * ratio) <= 1 && Math.abs(pixels.height - 100 * ratio) <= 1, `Captured ${pixels.width}x${pixels.height} at ratio ${ratio}`)
    assert.ok(pixels.share >= 0.99, `Only ${pixels.share} of the captured pixels are one color`)
    // The PNG carries the display's color profile; decoded with it, it is the page's own color.
    pixels.mode.forEach((value, index) => assert.ok(Math.abs(value - swatch[index]!) <= 3, `Captured ${pixels.mode}`))
    // The comment did not touch what the composer holds.
    await expect(composer).toHaveValue('Unsent draft')
    await shot('area-message.png')

    // Text of a workspace file: the dialog appears beside the selection with its
    // field focused, the text stays marked and can still be copied, and the
    // message quotes it above the comment.
    // The file tree is its own toggle beside whichever tab is shown; it is shown, not toggled away.
    const files = panel.getByLabel('Workspace files', {exact: true})
    const showFiles = async () => {
      if (!await files.isVisible()) await panel.getByRole('button', {name: 'Files', exact: true}).click()
      await expect(files).toBeVisible()
    }
    await showFiles()
    await files.getByRole('button', {name: 'sample', exact: true}).click()
    await files.getByRole('button', {name: 'program', exact: true}).click()
    await files.getByRole('button', {name: 'index.html', exact: true}).click()
    const code = panel.getByRole('region', {name: 'html code', exact: true})
    await expect(code).toContainText('<h1>Sample site</h1>')
    await selectText(window, code, 'Sample site')
    await presented()
    assert.equal(await window.evaluate(() => CSS.highlights.has('berry-comment')), true)
    await adjoins(window, 'top')
    await shot('text-dialog.png')
    // With nothing marked in the comment, copying copies the selected text. The
    // clipboard belongs to the person using this desktop: it is given back.
    // Its contents are read out whole before the copy replaces them.
    await session.app.evaluate(async ({clipboard, ClipboardItem}) => {
      const items = await clipboard.read()
      ;(globalThis as unknown as {kept: unknown}).kept = await Promise.all(items.map(async (item: any) =>
        new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async (type: string) => [type, await item.getType(type)]))))))
    })
    try {
      await session.app.evaluate(({clipboard}) => clipboard.writeText('Not copied'))
      await window.keyboard.press('Control+C')
      await expect.poll(() => session.app.evaluate(({clipboard}) => clipboard.readText())).toBe('Sample site')
    } finally {
      await session.app.evaluate(async ({clipboard}) => {
        const kept = (globalThis as unknown as {kept: Parameters<typeof clipboard.write>[0]}).kept
        if (kept.length) await clipboard.write(kept)
        else clipboard.clear()
      })
    }
    await expect(dialog).toBeVisible()
    await window.keyboard.type('Use a larger heading')
    await expect(dialog.getByRole('textbox', {name: 'Comment', exact: true})).toHaveValue('Use a larger heading')
    // The quoted text stays marked while the comment holds the focus.
    assert.equal(await window.evaluate(() => CSS.highlights.has('berry-comment')), true)
    await shot('text-comment.png')
    await window.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    // The quote is its own part, before the comment, saying where in the file it is.
    const quoted = 'Sample site'
    const after = await session.wait(inputs, values => values.length === before + 2)
    const commented = after.at(-1) as Sent
    assert.deepEqual(commented.parts.map(part => part.text), [quoted, 'Use a larger heading'])
    assert.equal(commented.parts[1]!.metadata, undefined)
    sources.text = [targetsOf(sourcesOf(commented.parts[0]!), siteUrl)]
    const at = page.indexOf('<h1>Sample site') + 4
    assert.deepEqual(sources.text, [[`sample/program/index.html TextQuoteSelector(Sample site) TextPositionSelector(${at},${at + 11}) FragmentSelector(line=4,5)`]])
    await expect(main.getByTestId('message-bubble').filter({hasText: 'Use a larger heading'})).toHaveCount(1)
    assert.equal(await window.evaluate(() => CSS.highlights.has('berry-comment')), false)

    // Cancel, Escape and clicking away each clear the selection and send nothing.
    await selectText(window, main, 'Create and install a sample site that shows its name.')
    await presented()
    await follows(window)
    await shot('text-scrolled.png')
    await dialog.getByRole('button', {name: 'Cancel', exact: true}).click()
    await expect(dialog).toBeHidden()
    assert.equal(await window.evaluate(() => document.getSelection()?.isCollapsed), true)
    assert.equal(await window.evaluate(() => CSS.highlights.has('berry-comment')), false)
    await panel.getByRole('button', {name: 'Comment on an area', exact: true}).click()
    // An area at the bottom of the view leaves no room below once the comment
    // grows over a few lines: the dialog moves above the frame.
    const view = (await code.boundingBox())!
    await drag(window, {x: view.x + 40, y: view.y + view.height - 90}, {x: view.x + 300, y: view.y + view.height - 2})
    await presented()
    await window.keyboard.type('Never sent')
    for (const line of ['second line', 'third line', 'fourth line']) {await window.keyboard.press('Shift+Enter'); await window.keyboard.type(line)}
    await expect(dialog).toHaveAttribute('data-side', 'bottom')
    await adjoins(window, 'bottom')
    await shot('area-dialog-above.png')
    await window.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(layer).toHaveCount(0)
    await selectText(window, code, 'Sample site')
    await expect(dialog).toBeVisible()
    const empty = (await code.boundingBox())!
    await window.mouse.click(empty.x + 200, empty.y + empty.height - 40)
    await expect(dialog).toBeHidden()
    await shot('cancelled.png')
    // A window minimized between the release and its capture still gives the
    // picture: a selection is never dropped for the window's state.
    await panel.getByRole('button', {name: 'Comment on an area', exact: true}).click()
    const lower = (await code.boundingBox())!
    await window.mouse.move(lower.x + 40, lower.y + 40); await window.mouse.down()
    for (let step = 1; step <= 5; step++) await window.mouse.move(lower.x + 40 + 20 * step, lower.y + 40 + 12 * step)
    // A window someone already minimized stays so; only the journey's own minimizing is undone, without focus.
    const minimizedBefore = await session.app.evaluate(({BrowserWindow}) => {
      const shown = BrowserWindow.getAllWindows().find((item: any) => item.webContents.getURL().startsWith('http'))!, before = shown.isMinimized()
      shown.minimize()
      return before
    })
    await session.wait(() => session.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().some((item: any) => item.isMinimized())), minimized => minimized)
    await window.mouse.up()
    await expect(dialog).toBeVisible()
    if (!minimizedBefore) await session.app.evaluate(({BrowserWindow}) => {for (const item of BrowserWindow.getAllWindows() as any[]) if (item.isMinimized()) item.showInactive()})
    await window.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(layer).toHaveCount(0)
    await new Promise(resolve => setTimeout(resolve, 2000))
    assert.equal((await inputs()).length, before + 2)
    await expect(composer).toHaveValue('Unsent draft')
    await shot('chat.png')

    // Files dropped on the conversation join the draft, from the workspace tree
    // and from the system; nothing is sent until the person sends the message.
    // Every drag event of this drop, with its target, is evidence of where the drop went.
    await window.evaluate(() => {
      const seen: unknown[] = []
      ;(window as unknown as {drops: unknown[]}).drops = seen
      for (const type of ['pointerdown', 'dragstart', 'dragenter', 'drop', 'dragend', 'pointerup']) document.addEventListener(type, event => {
        const target = event.target instanceof Element ? event.target : undefined
        seen.push({type, at: Math.round(performance.now()), x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY,
          target: target ? `${target.tagName.toLowerCase()}${target.id ? '#' + target.id : ''}${target.getAttribute('data-testid') ? '[' + target.getAttribute('data-testid') + ']' : ''}` : String(event.target),
          drop: !!target?.closest('[data-file-drop]'), types: [...(event as DragEvent).dataTransfer?.types ?? []]})
      }, true)
    })
    // Files are dropped where a person drops them: on the composer, which is always in view.
    await files.getByRole('button', {name: 'index.html', exact: true}).dragTo(composer)
    try {await expect(main.getByRole('button', {name: 'Remove index.html', exact: true})).toBeVisible()}
    finally {await session.evidence.json('drop-events', await window.evaluate(() => (window as unknown as {drops: unknown[]}).drops) as any)}
    const system = await window.evaluateHandle(() => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(['Notes from the system.'], 'notes.txt', {type: 'text/plain'}))
      return transfer
    })
    const target = main.getByTestId('conversation-message').first()
    await target.dispatchEvent('dragenter', {dataTransfer: system})
    await target.dispatchEvent('dragover', {dataTransfer: system})
    await expect(main.getByTestId('file-drop')).toBeVisible()
    await shot('drop-zone.png')
    await target.dispatchEvent('drop', {dataTransfer: system})
    await expect(main.getByTestId('file-drop')).toHaveCount(0)
    await expect(main.getByRole('button', {name: 'Remove notes.txt', exact: true})).toBeVisible()
    await shot('drop-draft.png')
    assert.equal((await inputs()).length, before + 2)
    await composer.press('Enter')
    // The dropped files come first, in the order they were dropped, then the typed text.
    const dropped = (await session.wait(inputs, values => values.length === before + 3)).at(-1) as Sent
    const droppedParts = dropped.parts
    assert.deepEqual(droppedParts.map(part => part.text ?? part.filename), ['index.html', 'notes.txt', 'Unsent draft'])
    sources.dropped = [targetsOf(sourcesOf(droppedParts[0]!), siteUrl)]
    assert.deepEqual(sources.dropped, [['sample/program/index.html']])
    assert.equal(droppedParts[1]!.metadata, undefined, 'A file from the system names no source')
    assert.equal(Buffer.from(droppedParts[0]!.raw!, 'base64').toString(), page)
    assert.equal(Buffer.from(droppedParts[1]!.raw!, 'base64').toString(), 'Notes from the system.')
    await expect(composer).toHaveValue('')
    await shot('drop-message.png')

    // Text and an image dragged out of the preview, and an image out of a file,
    // with the system's own pointer, as a person drags, then text of a file added
    // from the comment dialog: each is staged in the draft in turn, the quotes
    // shown above the field as messengers show them, the images as attachments.
    // The window stays above others while the pointer moves.
    const shown = (topmost: boolean) => session.app.evaluate(({BrowserWindow}, topmost) => {
      const item = BrowserWindow.getAllWindows().find((window: any) => window.webContents.getURL().startsWith('http'))! as any
      item.setAlwaysOnTop(topmost)
      if (topmost) {item.show(); item.focus()}
    }, topmost)
    const onScreen = async (target: Locator, x?: number) => {
      const box = (await target.boundingBox())!
      return session.app.evaluate(({BrowserWindow, screen}, point) => {
        const item = BrowserWindow.getAllWindows().find((window: any) => window.webContents.getURL().startsWith('http'))! as any
        const bounds = item.getContentBounds(), zoom = item.webContents.getZoomFactor()
        const dip = {x: Math.round(bounds.x + point.x * zoom), y: Math.round(bounds.y + point.y * zoom)}
        return {dip, screen: screen.dipToScreenPoint(dip)}
      }, {x: x ?? box.x + box.width / 2, y: box.y + box.height / 2})
    }
    // Each gesture keeps its evidence: whether its source began a drag, what the
    // window was handed, where the pointer was released and whether the draft
    // took it. The desktop is shared with a person using it: a gesture whose
    // input did not reach its source, or whose pointer another hand moved away
    // from the target, is given again, from its source prepared afresh, since a
    // pointer that began no drag may have changed what is selected; a drag
    // released on its target and not taken fails.
    const pull = async (label: string, host: Locator, source: Locator, target: Locator, done: Locator, x?: number, prepare?: () => Promise<void>) => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        await prepare?.()
        await host.evaluate(() => {
          const record = globalThis as unknown as {dragStarts: number; counting?: boolean}
          record.dragStarts = 0
          if (!record.counting) {record.counting = true; addEventListener('dragstart', () => {record.dragStarts++}, true)}
        })
        await window.evaluate(() => {
          const record = globalThis as unknown as {relayed: string[]; relaying?: boolean; berry?: {onDrag?(listener: (drag: {phase: string}) => void): () => void}}
          record.relayed = []
          if (!record.relaying) {record.relaying = true; record.berry?.onDrag?.(drag => {record.relayed.push(drag.phase)})}
        })
        const from = await onScreen(source, x), to = await onScreen(target)
        await shown(true)
        let released: {x: number; y: number}
        try {
          await dragPointer(from.screen, to.screen, session.signal)
          released = await session.app.evaluate(({screen}) => screen.getCursorScreenPoint())
        } finally {await shown(false)}
        const taken = await done.waitFor({timeout: 5000}).then(() => true, () => false)
        const started = await host.evaluate(() => (globalThis as unknown as {dragStarts: number}).dragStarts)
        const displaced = Math.hypot(released.x - to.dip.x, released.y - to.dip.y) > 4
        gestures.push({label, attempt, taken, started, target: to.dip, released, relayed: await window.evaluate(() => (globalThis as unknown as {relayed: string[]}).relayed)})
        if (taken) return
        if (started && !displaced) break
      }
      throw new Error(`The ${label} drag was not taken: ${JSON.stringify(gestures.at(-1))}`)
    }
    await panel.getByRole('tab', {name: 'Sample site', exact: true}).click()
    const heading = site.getByRole('heading', {name: 'Sample site', exact: true})
    const chip = main.getByTestId('draft-quotes')
    await pull('preview text', site.locator('body'), heading, main.getByTestId('message-bubble').filter({hasText: 'Unsent draft'}), chip, (await heading.boundingBox())!.x + 14,
      () => heading.click({clickCount: 3}))
    await expect(chip).toContainText('Sample site')
    await expect(chip.getByRole('button', {name: 'Remove quote', exact: true})).toBeVisible()
    await expect(composer).toHaveValue('')
    await pull('preview image', site.locator('body'), site.locator('#mark'), composer, main.getByRole('button', {name: 'Remove mark.png', exact: true}))
    writeFileSync(join(f.directory, 'workspace', 'sample', 'photo.png'), mark)
    await showFiles()
    await files.getByRole('button', {name: 'photo.png', exact: true}).click()
    const photo = panel.locator('img[alt="photo.png"]')
    await expect.poll(() => photo.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(96)
    await pull('file image', window.locator('body'), photo, main.getByTestId('message-bubble').filter({hasText: 'Unsent draft'}), main.getByRole('button', {name: 'Remove photo.png', exact: true}))
    // A second quote joins the first: added from the dialog without a comment, nothing is sent.
    await files.getByRole('button', {name: 'index.html', exact: true}).click()
    await expect(code).toContainText('<h1>Sample site</h1>')
    await selectText(window, code, 'Sample site')
    await presented()
    await dialog.getByRole('button', {name: 'Add to message', exact: true}).click()
    await expect(dialog).toBeHidden()
    await expect(chip.getByTestId('quote-bubble')).toHaveCount(2)
    assert.equal((await inputs()).length, before + 3)
    await composer.fill('Like this heading')
    await shot('reply-chip.png')
    // The same at a phone's width, with the side panel closed.
    const width = async (wide: number) => {
      await session.app.evaluate(({BrowserWindow}, wide) => {
        const item = BrowserWindow.getAllWindows().find((window: any) => window.webContents.getURL().startsWith('http'))! as any
        item.setContentBounds({x: 40, y: 40, width: wide, height: 900})
      }, wide)
      await expect.poll(() => window.evaluate(() => innerWidth)).toBe(wide)
    }
    await window.getByRole('button', {name: 'Close side panel', exact: true}).click()
    await width(480)
    await shot('reply-chip-narrow.png')
    await width(1400)
    await composer.press('Enter')
    // Every staged part, in the order it was staged, says where it came from;
    // the typed text follows them. The static site names no workspace file.
    const replied = (await session.wait(inputs, values => values.length === before + 4)).at(-1) as Sent
    const repliedParts = replied.parts
    assert.deepEqual(repliedParts.map(part => part.text?.trim() ?? part.filename), ['Sample site', 'mark.png', 'photo.png', 'Sample site', 'Like this heading'])
    sources.replied = repliedParts.slice(0, 4).map(part => targetsOf(sourcesOf(part), siteUrl))
    assert.deepEqual(sources.replied, [['<site>/ CssSelector(body > h1)>TextQuoteSelector(Sample site)'], ['<site>/mark.png'], ['sample/photo.png'],
      [`sample/program/index.html TextQuoteSelector(Sample site) TextPositionSelector(${at},${at + 11}) FragmentSelector(line=4,5)`]])
    assert.equal(repliedParts[4]!.metadata, undefined)
    for (const part of repliedParts.slice(1, 3)) {
      assert.equal(part.mediaType, 'image/png')
      assert.ok(Buffer.from(part.raw!, 'base64').equals(mark), 'An attached image is the bytes the site serves and the file holds')
    }
    await expect(chip).toHaveCount(0)
    // In the feed a message shows each quote it answers above it, whether it was
    // dragged, added or made by the comment dialog. A long passage dropped
    // without a known source is quoted the same way.
    const older = ['Older quote', 'with a second line', 'a third line', 'a fourth line', 'and a fifth line'].join('\n')
    const olderPassage = await window.evaluateHandle(text => {
      const transfer = new DataTransfer()
      transfer.setData('text/plain', text)
      return transfer
    }, older)
    for (const type of ['dragenter', 'dragover', 'drop']) await main.getByTestId('conversation-message').first().dispatchEvent(type, {dataTransfer: olderPassage})
    await expect(chip).toContainText('Older quote')
    await composer.fill('Older reply')
    await composer.press('Enter')
    await session.wait(inputs, values => values.length === before + 5
      && JSON.stringify(values.at(-1)) === JSON.stringify({parts: [{text: older}, {text: 'Older reply'}]}))
    // The quote is its own bubble right above the reply's, inside the same message.
    const said = (text: string) => main.getByTestId('message-bubble').filter({hasText: text})
    const message = (text: string) => main.getByTestId('conversation-message').filter({has: window.getByTestId('message-bubble').filter({hasText: text})})
    const quotes: Record<string, string[]> = {}
    for (const [text, quoted] of [['Like this heading', ['Sample site', 'Sample site']], ['Use a larger heading', ['Sample site']], ['Older reply', [older]]] as const) {
      await expect(said(text)).toHaveCount(1)
      await expect.poll(() => message(text).getByTestId('reply-quote').allTextContents()).toEqual(quoted)
      await expect(said(text)).toHaveText(text)
      const [above, below] = [(await message(text).getByTestId('quote-bubble').last().boundingBox())!, (await said(text).boundingBox())!]
      assert.ok(below.y > above.y && below.y < above.y + above.height, `The reply bubble overlaps the last quote's lower edge: ${JSON.stringify({above, below})}`)
      quotes[text] = await message(text).getByTestId('reply-quote').allTextContents()
    }
    // A short quote shows whole, with nothing to open. A long one is clamped to
    // a few lines until it is opened, by its control or by pressing the quote,
    // and closes again from the keyboard.
    await expect(message('Like this heading').getByRole('button', {name: 'Show more', exact: true})).toHaveCount(0)
    // The reply arrow sits beside the quote's last shown line, leading down into the reply.
    const arrowAtEnd = async (scope: Locator) => {
      const [arrow, quote] = [(await scope.getByTestId('reply-arrow').last().boundingBox())!, (await scope.getByTestId('reply-quote').last().boundingBox())!]
      assert.ok(Math.abs(arrow.y + arrow.height - (quote.y + quote.height)) <= 2 && arrow.x < quote.x, `The reply arrow leads the quote's last shown line: ${JSON.stringify({arrow, quote})}`)
    }
    await arrowAtEnd(message('Like this heading'))
    const long = message('Older reply'), longQuote = long.getByTestId('reply-quote')
    const hidden = () => longQuote.evaluate(node => node.scrollHeight - node.clientHeight)
    const tall = async () => (await longQuote.boundingBox())!.height
    await long.scrollIntoViewIfNeeded()
    await expect(long.getByRole('button', {name: 'Show more', exact: true})).toBeVisible()
    assert.ok(await hidden() > 0, 'A long quote is clamped')
    // Heights are laid out in fractions of a pixel; a clamp is the same within half of one.
    const clampedHeight = await tall()
    await arrowAtEnd(long)
    await shot('reply-long.png')
    await long.getByRole('button', {name: 'Show more', exact: true}).click()
    await expect(long.getByRole('button', {name: 'Show less', exact: true})).toBeVisible()
    assert.equal(await hidden(), 0, 'An opened quote shows its whole text')
    assert.ok(await tall() > clampedHeight, 'An opened quote is taller than the clamped one')
    await arrowAtEnd(long)
    await shot('reply-long-open.png')
    await long.getByRole('button', {name: 'Show less', exact: true}).focus()
    await window.keyboard.press('Enter')
    await expect(long.getByRole('button', {name: 'Show more', exact: true})).toBeVisible()
    assert.ok(Math.abs(await tall() - clampedHeight) < 0.5, 'A closed quote is clamped again')
    await longQuote.click()
    await expect(long.getByRole('button', {name: 'Show less', exact: true})).toBeVisible()
    await longQuote.click()
    await expect(long.getByRole('button', {name: 'Show more', exact: true})).toBeVisible()
    assert.ok(Math.abs(await tall() - clampedHeight) < 0.5, 'A closed quote is clamped again')
    const answered = message('Like this heading')
    await expect(answered.getByTestId('attachment-gallery').locator('img')).toHaveCount(2)
    await said('Older reply').scrollIntoViewIfNeeded()
    await shot('reply-feed.png')
    await width(480)
    await said('Older reply').scrollIntoViewIfNeeded()
    await shot('reply-feed-narrow.png')
    await width(1400)
    // A long drafted quote opens within a few lines, scrolling inside its bubble,
    // so the field writing the reply stays in view.
    const longText = Array.from({length: 24}, (_, index) => `Line ${index + 1} of a long passage to reply to`).join('\n')
    const passage = await window.evaluateHandle(text => {
      const transfer = new DataTransfer()
      transfer.setData('text/plain', text)
      return transfer
    }, longText)
    const landing = main.getByTestId('conversation-message').first()
    for (const type of ['dragenter', 'dragover', 'drop']) await landing.dispatchEvent(type, {dataTransfer: passage})
    await expect(chip.getByRole('button', {name: 'Show more', exact: true})).toBeVisible()
    await chip.getByRole('button', {name: 'Show more', exact: true}).click()
    await expect(chip.getByRole('button', {name: 'Show less', exact: true})).toBeVisible()
    await expect.poll(() => chip.getByTestId('reply-quote').textContent()).toBe(longText)
    const [bubbleBox, quoteBox, fieldBox, viewport] = [(await chip.getByTestId('quote-bubble').boundingBox())!, (await chip.getByTestId('reply-quote').boundingBox())!,
      (await composer.boundingBox())!, await window.evaluate(() => innerHeight)]
    assert.ok(quoteBox.height > bubbleBox.height, `The opened quote scrolls inside its bubble: ${JSON.stringify({bubbleBox, quoteBox})}`)
    assert.ok(fieldBox.y + fieldBox.height <= viewport, `The composer's field stays in view: ${JSON.stringify({fieldBox, viewport})}`)
    await shot('reply-long-draft.png')
    await chip.getByRole('button', {name: 'Show less', exact: true}).click()
    await expect(chip.getByRole('button', {name: 'Show more', exact: true})).toBeVisible()
    await chip.getByRole('button', {name: 'Remove quote', exact: true}).click()
    await expect(chip).toHaveCount(0)
    assert.equal((await inputs()).length, before + 5)
    // The last of the agent's answers, which the selection below marks.
    const noted = main.getByTestId('message-bubble').filter({hasText: /^Noted\.$/}).last()
    const notedId = (await noted.locator('xpath=ancestor::*[@data-testid="conversation-message"][1]').getAttribute('data-message-id'))!
    await selectText(window, main, 'Noted.')
    await presented()
    await window.keyboard.type('Why noted?')
    await window.keyboard.press('Enter')
    // A quoted message is named by its Berry address: its thread and its identity.
    const chat = (await session.wait(inputs, values => values.length === before + 6)).at(-1) as Sent
    assert.deepEqual(chat.parts.map(part => part.text), ['Noted.', 'Why noted?'])
    const address = new URL(sourcesOf(chat.parts[0]!)[0]!.source.uri)
    assert.deepEqual([address.pathname, address.searchParams.get('thread'), address.searchParams.get('id')], ['/message', thread, notedId])
    sources.chat = [targetsOf(sourcesOf(chat.parts[0]!), siteUrl)]
    assert.deepEqual(sources.chat, [['<message> TextQuoteSelector(Noted.)']])
    await expect(said('Why noted?')).toHaveCount(1)
    for (const term of ['anno.jsonld', 'resource_link', 'SpecificResource', 'Selector', 'xywh=', 'berry://']) await expect(main).not.toContainText(term)
    await expect(main.locator('[data-composer]')).not.toContainText('resource_link')
    await shot('annotated-feed.png')
    const result = {installations: f.installs().length, ratio, display, pixels, area: areaText, quoted, dropped: droppedParts.map(part => part.text ?? part.filename),
      replied: repliedParts.map(part => part.text?.trim() ?? part.filename), quotes, sources, errors}
    await session.evidence.json('result', result)
    assert.deepEqual(errors, [])
  } finally {
    sampling = false
    await sampler
    await session.evidence.json('windows', samples as any)
    await session.evidence.json('gestures', gestures as any)
    try {
      await session.evidence.save('selection-comment-history.bundle', await f.machine.export(), 'application/json')
      await session.capture()
    } finally {await session.close(); await f.close(); await runtime.close()}
  }
}
