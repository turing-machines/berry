import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import type {Page} from '../../clients/app/node_modules/@playwright/test/index.js'

// A revisit must reuse the live document, not merely restore its saved form.
// Record every painted height so a final, settled screenshot cannot hide jumps.
export async function inspectCardRevisit(page: Page) {
  const feed = page.getByTestId('conversation-history')
  const title = '02 · Изображение, профиль, метки', iframe = feed.locator(`iframe[title="${title}"]`)
  const wheel = async (delta: number) => {
    const box = await feed.boundingBox(); assert.ok(box)
    await page.mouse.move(box.x + 30, box.y + 150); await page.mouse.wheel(0, delta); await delay(200)
  }
  const reach = async () => {
    await wheel(-100000)
    for (let n = 0; n < 70; n++) {
      const visible = await iframe.count() && await iframe.evaluate(node => getComputedStyle(node).visibility === 'visible')
      const box = visible ? await iframe.boundingBox() : null
      if (box && box.y >= 80 && box.y < 220) return
      await wheel(box ? Math.max(-800, Math.min(800, box.y - 150)) : 500)
    }
    throw Error('Image card was not reached during revisit')
  }
  await reach()
  const frame = await (await iframe.elementHandle())!.contentFrame(); assert.ok(frame)
  await page.waitForFunction(element => (element as HTMLIFrameElement).clientHeight > 400, await iframe.elementHandle())
  await delay(300)
  const height = (await iframe.boundingBox())!.height
  const marker = await frame.evaluate(() => {
    const value = crypto.randomUUID(); document.documentElement.dataset.revisit = value; return value
  })
  await page.evaluate(title => {
    const samples: {height: number; top: number; scroll: number}[] = []
    let request = 0
    const record = () => {
      const feed = document.querySelector<HTMLElement>('[data-testid="conversation-history"]')!
      const card = [...feed.querySelectorAll<HTMLIFrameElement>('iframe')].find(node => node.title === title)
      if (card && getComputedStyle(card).visibility === 'visible') {
        const box = card.getBoundingClientRect(), view = feed.getBoundingClientRect()
        if (box.bottom > view.top && box.top < view.bottom) samples.push({height: box.height, top: box.top, scroll: feed.scrollTop})
      }
      if (samples.length < 1500) request = requestAnimationFrame(record)
    }
    request = requestAnimationFrame(record)
    Object.assign(window, {cardRevisit: {samples, stop: () => cancelAnimationFrame(request)}})
  }, title)
  let away = false
  try {
    for (let n = 0; n < 8; n++) await wheel(650)
    const box = await iframe.count() ? await iframe.boundingBox() : null
    away = !box || box.y + box.height < 48 || await iframe.evaluate(node => getComputedStyle(node).visibility === 'hidden')
    await reach(); await delay(400)
    const restored = await (await iframe.elementHandle())!.contentFrame(); assert.ok(restored)
    const sameDocument = await restored.evaluate(() => document.documentElement.dataset.revisit) === marker
    const samples = await page.evaluate(() => (window as unknown as {cardRevisit: {samples: {height: number; top: number; scroll: number}[]}}).cardRevisit.samples)
    return {away, sameDocument, detached: frame.isDetached(), height, samples,
      retained: await feed.locator('[data-retained="true"]').count(),
      hiddenInert: await feed.locator('[data-retained="true"]').evaluateAll(nodes => nodes.every(node => node.hasAttribute('inert') && node.getAttribute('aria-hidden') === 'true' && !node.hasAttribute('data-index')))}
  } finally {
    await page.evaluate(() => (window as unknown as {cardRevisit: {stop(): void}}).cardRevisit.stop())
  }
}
