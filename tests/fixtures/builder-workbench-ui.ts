import type {Locator, Page, expect as Expect} from '../../clients/app/node_modules/@playwright/test/index.js'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

const agent = (description: string) => `---\nname: greeter\ndescription: ${description}\nmodel:\n  select:\n    operation: generation\ntools:\n  - files.read\n---\n# Greeter\n\nGreet the person warmly and keep it short.\n`

// Two seconds of a 440 Hz tone as 16-bit mono PCM.
function tone(): Buffer {
  const rate = 8000, samples = rate * 2, data = Buffer.alloc(samples * 2)
  for (let index = 0; index < samples; index++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * index / rate) * 8000), index * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

// The pointer drags a separator by an exact distance, as a person does.
async function drag(page: Page, separator: Locator, distance: number) {
  const box = (await separator.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y); await page.mouse.down()
  for (let step = 1; step <= 8; step++) await page.mouse.move(x + distance * step / 8, y)
  await page.mouse.up()
}
const value = async (separator: Locator) => Number(await separator.getAttribute('aria-valuenow'))
// A tab's text also holds its icon glyph; its name is the title alone.
const names = (tabs: Locator) => () => tabs.getByRole('tab').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))

export async function builderWorkbenchUI(page: Page, expect: typeof Expect, screenshot: (name: string) => Promise<unknown>, releaseVerification: () => void, workspace: string) {
  const composer = page.locator('#workspace-main:visible').getByRole('textbox', {name:'Message',exact:true})
  const panel = page.locator('#workspace-dock:visible')
  await expect(composer).toBeVisible()
  await expect(page.getByRole('button', {name:'Development review',exact:true})).toHaveCount(0)
  // An empty workspace has nothing to show: before any file the conversation offers no Code.
  await expect(page.getByRole('button', {name:'Code',exact:true})).toHaveCount(0)
  const tabs = panel.getByRole('tablist', {name:'Open tabs',exact:true})
  await composer.fill('Create and install a sample site that shows its name.')
  await composer.press('Enter')
  // The served candidate attaches to this conversation and names the panel.
  const project = page.getByRole('button', {name:'Sample site',exact:true})
  await expect(project).toBeVisible({timeout:60000})
  await project.click()
  // The site is a tab of the same strip as the files it is built from, one the
  // person cannot close; the tree is its own toggle beside whichever tab is shown.
  await expect(tabs.getByRole('tab', {name:'Sample site',exact:true})).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.getByRole('button', {name:'Close Sample site',exact:true})).toHaveCount(0)
  await expect(panel.getByLabel('Workspace files',{exact:true})).toBeVisible()
  // The tree follows the disk; there is nothing to refresh by hand.
  await expect(panel.getByRole('button', {name:'Refresh files',exact:true})).toHaveCount(0)
  // The dock and the file tree resize with one splitter: the pane follows the pointer exactly.
  const dock = page.getByRole('separator', {name:'Resize dock',exact:true})
  const docked = await value(dock), dockMaximum = Number(await dock.getAttribute('aria-valuemax'))
  await drag(page, dock, -200)
  await expect(dock).toHaveAttribute('aria-valuenow', String(Math.min(dockMaximum, docked + 200)))
  const files = panel.getByLabel('Workspace files',{exact:true})
  const resize = panel.getByRole('separator', {name:'Resize files',exact:true})
  const before = await value(resize), width = (await files.boundingBox())!.width
  await drag(page, resize, 80)
  await expect(resize).toHaveAttribute('aria-valuenow', String(before + 80))
  await expect.poll(async () => Math.round((await files.boundingBox())!.width - width)).toBe(80)
  await files.getByRole('button', {name:'sample',exact:true}).click()
  await files.getByRole('button', {name:'program',exact:true}).click()
  await files.getByRole('button', {name:'index.html',exact:true}).click()
  const code = panel.getByRole('region', {name:'html code',exact:true})
  await expect(code).toContainText('<h1>Sample site</h1>')
  await expect(code.locator('.hljs-tag').first()).toBeVisible()
  await expect(tabs.getByRole('tab', {name:'index.html',exact:true})).toHaveAttribute('aria-selected', 'true')
  await screenshot('code.png')

  // An agent writes into the workspace while the person reads: the tree and the open file follow.
  writeFileSync(join(workspace, 'sample', 'greeter.md'), agent('Greet the person by name.'))
  mkdirSync(join(workspace, 'sample', 'media'))
  writeFileSync(join(workspace, 'sample', 'media', 'apple.jpg'), readFileSync(new URL('../../evals/fixtures/food/red-apple.jpg', import.meta.url)))
  writeFileSync(join(workspace, 'sample', 'media', 'clip.mp4'), readFileSync(new URL('./attachment.mp4', import.meta.url)))
  writeFileSync(join(workspace, 'sample', 'media', 'tone.wav'), tone())
  await files.getByRole('button', {name:'greeter.md',exact:true}).click()
  const source = panel.getByRole('region', {name:'md code',exact:true}), header = source.locator('[data-frontmatter]')
  // Agent and skill frontmatter is YAML in the app's own colors, set apart from the instructions.
  await expect(header).toContainText('description: Greet the person by name.')
  await expect(header).not.toContainText('Greet the person warmly')
  await expect(source.locator('code:not([data-frontmatter]) .hljs-section')).toHaveText('# Greeter')
  const selected = tabs.getByRole('tab', {name:'greeter.md',exact:true})
  await expect(selected).toHaveAttribute('aria-selected', 'true')
  const accent = await selected.evaluate(node => getComputedStyle(node.querySelector('[dir]') ?? node).color)
  await expect(header.locator('.hljs-attr').first()).toHaveCSS('color', accent)
  const band = await header.evaluate(node => getComputedStyle(node).backgroundColor)
  expect(band).not.toBe(await source.evaluate(node => getComputedStyle(node.closest('figure')!).backgroundColor))
  writeFileSync(join(workspace, 'sample', 'greeter.md'), agent('Greet the person by their first name.'))
  await expect(header).toContainText('description: Greet the person by their first name.')
  await screenshot('frontmatter.png')

  // Images, video and audio open in the attachment viewer's own players, each in its tab.
  await files.getByRole('button', {name:'media',exact:true}).click()
  await files.getByRole('button', {name:'apple.jpg',exact:true}).click()
  await expect.poll(() => panel.locator('img[alt="apple.jpg"]').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
  await screenshot('image.png')
  await files.getByRole('button', {name:'clip.mp4',exact:true}).click()
  await expect.poll(() => panel.locator('video[aria-label="clip.mp4"]').evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(1)
  await screenshot('video.png')
  await files.getByRole('button', {name:'tone.wav',exact:true}).click()
  await expect.poll(() => panel.locator('audio[aria-label="tone.wav"]').evaluate((node: HTMLAudioElement) => Number.isFinite(node.duration) ? node.duration : 0)).toBeGreaterThan(1.9)
  await expect.poll(names(tabs)).toEqual(['Sample site', 'index.html', 'greeter.md', 'apple.jpg', 'clip.mp4', 'tone.wav'])
  await screenshot('tabs.png')
  await tabs.getByRole('button', {name:'Close tone.wav',exact:true}).click()
  await expect(tabs.getByRole('tab', {name:'clip.mp4',exact:true})).toHaveAttribute('aria-selected', 'true')
  await tabs.getByRole('button', {name:'Close greeter.md',exact:true}).click()
  await tabs.getByRole('tab', {name:'index.html',exact:true}).click()
  await expect.poll(names(tabs)).toEqual(['Sample site', 'index.html', 'apple.jpg', 'clip.mp4'])
  await expect(code).toContainText('<h1>Sample site</h1>')

  // The tree folds away to give the file the whole pane, and comes back.
  const shown = (await code.boundingBox())!.width
  await panel.getByRole('button', {name:'Files',exact:true}).click()
  await expect(files).toHaveCount(0)
  await expect.poll(async () => (await code.boundingBox())!.width).toBeGreaterThan(shown + 100)
  await screenshot('collapsed.png')
  // What the person left in the pane comes back when its dock opens again:
  // the folded tree, the open files and the one in front.
  await project.click()
  await expect(panel).toHaveCount(0)
  await project.click()
  await expect.poll(names(tabs)).toEqual(['Sample site', 'index.html', 'apple.jpg', 'clip.mp4'])
  await expect(tabs.getByRole('tab', {name:'index.html',exact:true})).toHaveAttribute('aria-selected', 'true')
  await expect(code).toContainText('<h1>Sample site</h1>')
  await expect(files).toHaveCount(0)
  await screenshot('reopened.png')
  await panel.getByRole('button', {name:'Files',exact:true}).click()
  await expect(files.getByRole('button', {name:'index.html',exact:true})).toBeVisible()

  // The finished result takes the content beside the open tree; the open files stay in the strip meanwhile.
  releaseVerification()
  const site = panel.frameLocator('iframe[title="Sample site"]')
  await expect(site.getByRole('heading', {name:'Sample site',exact:true})).toBeVisible({timeout:60000})
  await expect(tabs.getByRole('tab', {name:'Sample site',exact:true})).toHaveAttribute('aria-selected', 'true')
  await expect(code).toBeHidden()
  await expect(files.getByRole('button', {name:'index.html',exact:true})).toBeVisible()
  await screenshot('preview.png')
  await tabs.getByRole('tab', {name:'index.html',exact:true}).click()
  await expect(code).toContainText('<h1>Sample site</h1>')
  await expect.poll(names(tabs)).toEqual(['Sample site', 'index.html', 'apple.jpg', 'clip.mp4'])
  // A phone-width panel shows the selected tab or the list, never both squeezed.
  await page.setViewportSize({width:480,height:900})
  await expect(code).toBeVisible()
  await expect(files).toHaveCount(0)
  await screenshot('narrow.png')
  await panel.getByRole('button', {name:'Files',exact:true}).click()
  await expect(files.getByRole('button', {name:'index.html',exact:true})).toBeVisible()
  await expect(code).toBeHidden()
  await screenshot('narrow-files.png')
  await tabs.getByRole('tab', {name:'Sample site',exact:true}).click()
  await expect(files).toHaveCount(0)
  await expect(site.getByRole('heading', {name:'Sample site',exact:true})).toBeVisible()

  // Work in the conversation may rewrite the site it shows: when it ends, the
  // page loads again instead of staying as it was before the change.
  const frame = panel.locator('iframe[title="Sample site"]')
  await frame.evaluate(node => {node.setAttribute('data-before-work', '')})
  await composer.fill(followUp)
  await composer.press('Enter')
  await expect(page.locator('#workspace-main:visible').getByText(followUpAnswer, {exact:true})).toBeVisible({timeout:30000})
  await expect(panel.locator('iframe[title="Sample site"][data-before-work]')).toHaveCount(0)
  await expect(site.getByRole('heading', {name:'Sample site',exact:true})).toBeVisible()
}

// A later message the conversation answers itself, slowly enough that its work is seen running.
export const followUp = 'Thanks, that is what I wanted.', followUpAnswer = 'Glad it works.'
