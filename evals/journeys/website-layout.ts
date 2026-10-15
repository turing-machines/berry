import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'

// Render the exact retained document independently; this never restarts its
// authoring agent or claims to verify the original service lifecycle.
export default async function run(session: DesktopSession, input: {html: string; sha256: string}) {
  assert.equal(createHash('sha256').update(input.html).digest('hex'), input.sha256)
  await session.connectLocal()
  const opened = session.app.waitForEvent('window')
  await session.app.evaluate(({BrowserWindow}) => {
    const window = new BrowserWindow({show: false, webPreferences: {nodeIntegration: false, contextIsolation: true, sandbox: true}})
    void window.loadURL('about:blank')
  })
  const page = await opened, errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('https://website-evaluation.test/', route => route.fulfill({contentType: 'text/html; charset=utf-8', body: input.html}))
  await page.goto('https://website-evaluation.test/')
  await page.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth > 0))
  await page.evaluate(() => document.fonts.ready)
  const observations = []
  for (const width of [1440, 390]) {
    await page.setViewportSize({width, height: 844})
    const headings = page.locator('h1, h2')
    for (let i = 0; i < await headings.count(); i++) {
      const heading = headings.nth(i)
      // Observe the settled viewport, independently of the document's smooth
      // scrolling preference; a mid-scroll capture can hide the target text.
      await heading.evaluate(element => element.scrollIntoView({behavior: 'instant', block: 'center'}))
      await session.expect(heading).toBeVisible()
      const observation = await heading.evaluate(element => {
        const box = element.getBoundingClientRect(), style = getComputedStyle(element)
        return {text: element.textContent, x: box.x, right: box.right, y: box.y, bottom: box.bottom, height: box.height,
          opacity: style.opacity, color: style.color, overflow: document.documentElement.scrollWidth > innerWidth + 1}
      })
      assert.equal(observation.overflow, false)
      assert.ok(observation.x >= -1 && observation.right <= width + 1)
      assert.ok(observation.y >= -1 && observation.bottom <= 845)
      observations.push({width, ...observation})
      await session.evidence.save(`viewport/${width}/${i}.png`, await page.screenshot(), 'image/png')
    }
  }
  const sound = page.getByRole('button', {name: 'Звук выкл', exact: true})
  await sound.click()
  await session.expect(page.getByRole('button', {name: 'Звук вкл', exact: true})).toHaveAttribute('aria-pressed', 'true')
  assert.equal(await page.locator('video').evaluate(video => (video as HTMLVideoElement).muted), false)
  await page.getByRole('button', {name: 'Звук вкл', exact: true}).click()
  assert.equal(await page.locator('video').evaluate(video => (video as HTMLVideoElement).muted), true)
  await session.evidence.json('result', {passed: errors.length === 0, sha256: input.sha256, observations, errors, soundToggle: true})
  assert.deepEqual(errors, [])
}
