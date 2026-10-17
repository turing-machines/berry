import {inspectEntryLayout} from './conversation-feed.ts'
import assert from 'node:assert/strict'
import {open, writeFile} from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession, input: {movie: string}) {
  const {page, expect} = session, bytes = 100 * 1024 * 1024
  const movie = Buffer.from(input.movie, 'base64'), file = join(session.workspace, 'reference.mp4'), oversized = join(session.workspace, 'oversized.mp4')
  assert.ok(movie.length < 1048576)
  const output = await open(file, 'wx')
  try {
    await output.write(movie)
    const free = Buffer.alloc(8); free.writeUInt32BE(bytes - movie.length); free.write('free', 4)
    await output.write(free); await output.truncate(bytes)
  } finally {await output.close()}
  const large = await open(oversized, 'wx')
  try {await large.truncate(bytes + 1)} finally {await large.close()}
  const extra = join(session.workspace, 'extra.txt'); await writeFile(extra, 'x')
  const digest = async (path: string) => {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    return hash.digest('hex')
  }
  const expected = await digest(file)
  let uploads = 0
  page.on('request', request => {if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/files')) uploads++})
  await page.getByRole('button', {name: 'Agents', exact: true}).click()
  await page.getByRole('button', {name: 'Open assistant', exact: true}).click()
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  const pick = async (path: string) => {
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', {name: 'Attach files', exact: true}).click()
    await (await chooser).setFiles(path)
  }
  // No size refuses an attachment: a file past 100 MiB is retained like any other.
  await pick(oversized)
  await expect(page.getByRole('button', {name: 'Remove oversized.mp4', exact: true})).toBeVisible({timeout: 180000})
  assert.equal(uploads, 1)
  await page.getByRole('button', {name: 'Remove oversized.mp4', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Remove oversized.mp4', exact: true})).toHaveCount(0)
  await pick(file)
  await expect(page.getByRole('button', {name: 'Remove reference.mp4', exact: true})).toBeVisible({timeout: 180000})
  await expect.poll(()=>page.locator('video[aria-label="reference.mp4"]').evaluate((node:HTMLVideoElement)=>node.readyState),{timeout:180000}).toBeGreaterThanOrEqual(2)
  await pick(extra)
  await expect(page.getByRole('button', {name: 'Remove extra.txt', exact: true})).toBeVisible()
  await composer.fill('Inspect this retained reference with authorized tools.')
  const storage = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('berry:')).map(([key, value]) => ({key, bytes: value.length})))
  assert.ok(storage.every(item => item.bytes < 100000), 'Draft storage must not contain video base64')
  await page.reload()
  await page.getByRole('button', {name: 'Switch to assistant', exact: true}).click()
  await expect(composer).toHaveValue('Inspect this retained reference with authorized tools.')
  await expect(page.getByRole('button', {name: 'Remove reference.mp4', exact: true})).toBeVisible()
  await composer.press('Enter')
  await expect(page.getByRole('button', {name: 'Open reference.mp4', exact: true})).toBeVisible()
  await page.getByRole('button', {name: 'Open reference.mp4', exact: true}).click()
  const video = page.getByRole('dialog',{name:'File viewer',exact:true}).locator('video[aria-label="reference.mp4"]')
  await expect(video).toBeVisible({timeout: 180000})
  await session.wait(() => video.evaluate(element => (element as HTMLVideoElement).duration), value => value >= 1)
  await video.evaluate(async element => {const player = element as HTMLVideoElement; player.muted = true; await player.play()})
  await session.wait(() => video.evaluate(element => (element as HTMLVideoElement).currentTime), value => value > 0.1)
  await video.evaluate(element => (element as HTMLVideoElement).pause())
  const downloading = page.waitForEvent('download', {timeout: 180000})
  await page.getByRole('button', {name: 'Download file', exact: true}).click()
  const downloaded = await (await downloading).path()
  assert.ok(downloaded); assert.equal(await digest(downloaded), expected)
  await session.evidence.save('attachment.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
  await page.reload()
  await page.getByRole('button', {name: 'Switch to assistant', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Open reference.mp4', exact: true})).toBeVisible()
  await session.evidence.json('entry-layout',await inspectEntryLayout(page))
  assert.equal(uploads, 2, 'Each large file is uploaded once; reload, preview and download cannot replay an upload')
  await session.evidence.json('result', {bytes, uploads, restored: true, played: true, equal: true, larger: true, sha256: expected, storage})
}
