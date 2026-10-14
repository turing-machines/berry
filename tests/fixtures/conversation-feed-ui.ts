import assert from 'node:assert/strict'
import type {Page, expect as Expect} from '../../clients/app/node_modules/@playwright/test/index.js'
import type {Api, HistoryPage} from '../../clients/shared/api.ts'
import {history} from './client-navigation.ts'
import {inspectEntryLayout} from '../../evals/journeys/conversation-feed.ts'

type Frame = {at: number; top: number; gap: number; id?: string; offset?: number}
export async function conversationFeedJourney(page: Page, expect: typeof Expect, api: Api,
  fixture: {home: string; long: string}, save: (name: string, value: unknown) => Promise<void>) {
  const feed = page.locator('[data-testid="conversation-history"]:visible'), composer = page.getByRole('textbox', {name: 'Message', exact: true})
  const latest = page.getByRole('button', {name: 'Latest messages', exact: true})
  const gap = () => feed.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)
  let bottomCheck = 0
  const bottom = async () => {
    const check = ++bottomCheck
    let stable = 0
    try {await expect.poll(async () => {
      const measured = await feed.evaluate(node => {
        const content = node.querySelector('[data-testid="virtuoso-item-list"]') ?? node
        return node.scrollHeight > node.clientHeight && getComputedStyle(content).visibility === 'visible'
      })
      stable = measured && await gap() <= 3 ? stable + 1 : 0
      return stable
    }, {intervals: [75], timeout: 10000}).toBeGreaterThanOrEqual(3)} catch (error) {
      await save('bottom-failure', {check, latest: await latest.count(), geometry: await feed.evaluate(node => ({
        top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight,
        active: document.activeElement?.outerHTML.slice(0, 500),
      })), stack: error instanceof Error ? error.stack : String(error)})
      throw error
    }
  }
  const openLong = async () => {
    await history(page)
    await page.getByTestId('instance-' + fixture.long).getByRole('button', {name: /^Open instance of /}).click()
  }
  const trace = () => page.evaluate(() => {
    const frames: Frame[] = []
    const record = () => {
      const node = [...document.querySelectorAll<HTMLElement>('[data-testid="conversation-history"]')].find(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible')
      if (node) {
        const top = node.getBoundingClientRect().top
        const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => {
          const rect = row.getBoundingClientRect()
          return getComputedStyle(row).visibility === 'visible' && rect.bottom > top + 1 && rect.top < top + node.clientHeight
        })
        frames.push({at: performance.now(), top: node.scrollTop, gap: node.scrollHeight - node.clientHeight - node.scrollTop,
          ...(row ? {id: row.dataset.messageId!, offset: top - row.getBoundingClientRect().top} : {})})
      }
      if (frames.length < 360) request = requestAnimationFrame(record)
    }
    let request = requestAnimationFrame(record)
    Object.assign(window, {feedTrace: {frames, stop: () => cancelAnimationFrame(request)}})
  })
  const stop = async (name: string) => {
    // Include late layout/ResizeObserver work, not only the first correct frame.
    await page.waitForTimeout(400)
    const frames = await page.evaluate(() => {
      const trace = (window as unknown as {feedTrace: {frames: Frame[]; stop(): void}}).feedTrace
      trace.stop(); return trace.frames
    })
    await save(name, frames)
    return frames
  }
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await expect(composer).toBeEditable()
  await composer.fill('Home retained answer'); await composer.press('Enter')
  await expect(page.getByRole('heading', {name: 'A readable answer'})).toBeVisible()
  const answerBubble = feed.getByTestId('message-bubble').filter({has: page.getByRole('heading', {name: 'A readable answer'})})
  expect((await answerBubble.boundingBox())!.width).toBeLessThanOrEqual((await feed.boundingBox())!.width * .8)
  await save('text-entry-layout', await inspectEntryLayout(page))
  const layoutContent = {parts: [{text: 'Shared attachment layout'},
    {mediaType: 'image/png', filename: 'pixel.png', raw: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='},
    {mediaType: 'text/plain', filename: 'layout.txt', raw: Buffer.from('Shared file layout').toString('base64')}]}
  await api.sendInput(fixture.home, {id: 'feed-layout', content: layoutContent}, AbortSignal.timeout(15000))
  await expect(feed.getByTestId('attachment-gallery')).toHaveCount(2)
  await expect.poll(() => feed.locator('img').evaluateAll(nodes => nodes.every(node => (node as HTMLImageElement).naturalWidth > 0))).toBe(true)
  for (const [index, width] of [1180, 640, 1180].entries()) {
    await page.setViewportSize({width, height: 900})
    const layout = await inspectEntryLayout(page)
    expect(layout.filter(row => row.offsets.some(item => item.kind === 'attachment-gallery')).map(row => row.role).sort()).toEqual(['assistant', 'user'])
    await save('attachment-entry-layout-' + index + '-' + width, layout)
  }
  await history(page); await trace()
  await page.getByTestId('instance-' + fixture.long).getByRole('button', {name: /^Open instance of /}).click()
  await expect(page.getByText('Saved answer 899', {exact: false})).toBeVisible()
  const shortBubble = feed.getByTestId('message-bubble').filter({hasText: 'Saved answer 899'})
  expect((await shortBubble.boundingBox())!.width).toBeLessThan(540)
  await bottom()
  const opening = await stop('opening-frames')
  assert.ok(opening.filter(frame => frame.id).every(frame => frame.gap <= 3), 'Opening must never paint the wrong part of history')
  const rows = await page.locator('[data-testid="conversation-message"]:visible').count()
  assert.ok(rows < 100, `Long history stays virtualized (${rows} rows)`)
  // Small compositor wheel events model a precision touchpad. Newly measured
  // rows may change scrollTop, but an existing visible message must move in the
  // requested direction, never snap back to its pre-gesture bookmark.
  await feed.hover({position: {x: 10, y: 250}})
  const wheelSamples: {direction: number; before: number; after: number; requested: number}[] = []
  for (const direction of [-1, 1, -1]) {
    for (let step = 0; step < 128; step++) {
      const marker = await feed.evaluate(node => {
        const view = node.getBoundingClientRect()
        const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => {
          const box = row.getBoundingClientRect()
          return getComputedStyle(row).visibility === 'visible' && box.bottom > view.top + 60 && box.top < view.bottom - 60
        })!
        return {id: row.dataset.messageId!, top: row.getBoundingClientRect().top}
      })
      const requested = direction * (step % 2 ? 7.5 : 12.5)
      if(step%32===0)await save('precision-wheel-progress-'+direction+'-'+wheelSamples.length,{
        direction,step,samples:wheelSamples.length,
        page:await page.evaluate(()=>({visibility:document.visibilityState,focused:document.hasFocus()})),
      })
      // CDP wheel delivery has no Playwright action timeout. Bound its receipt
      // separately so an unacknowledged input retains a useful failure witness.
      let deadline:ReturnType<typeof setTimeout>|undefined
      try {
        await Promise.race([page.mouse.wheel(0,requested),new Promise<never>((_,reject)=>{
          deadline=setTimeout(()=>reject(new Error('Wheel input acknowledgement exceeded 15 seconds')),15000)
        })])
      } finally {clearTimeout(deadline)}
      await page.waitForTimeout(35)
      // A visible center row cannot be evicted by a twelve-pixel gesture. Read
      // the current tree directly: a locator would wait for a vanished row until
      // the trial deadline and conceal the geometry that caused its eviction.
      const after = await feed.evaluate((node, id) => {
        const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => row.dataset.messageId === id)
        if (!row) throw new Error('Wheel evicted its visible marker: ' + JSON.stringify({id, top: node.scrollTop,
          height: node.scrollHeight, viewport: node.clientHeight, focused: document.hasFocus(), visibility: document.visibilityState}))
        return row.getBoundingClientRect().top
      }, marker.id)
      wheelSamples.push({direction, before: marker.top, after, requested})
    }
  }
  const retained = await feed.locator('[data-retained="true"]').count()
  await save('retained-row-count', retained)
  assert.ok(retained <= 48, 'Recent row retention is bounded while traversing long history')
  await save('precision-wheel', wheelSamples)
  for (const direction of [-1, 1]) {
    const samples = wheelSamples.filter(sample => sample.direction === direction)
    const forward = samples.reduce((total, sample) => total + direction * (sample.before - sample.after), 0)
    const requested = samples.reduce((total, sample) => total + Math.abs(sample.requested), 0)
    assert.ok(Math.abs(forward - requested) <= requested * .1, `Small wheel gestures must retain their distance: ${forward}/${requested}`)
    assert.ok(samples.every(sample => direction * (sample.before - sample.after) >= -2), 'Measured rows must not reverse the reader’s wheel direction')
  }
  await latest.click(); await bottom()
  await feed.hover({position: {x: 10, y: 250}}); await page.mouse.wheel(0, -700)
  await expect(latest).toBeVisible()
  await page.waitForTimeout(200)
  const anchor = await feed.evaluate(node => {
    const top = node.getBoundingClientRect().top
    const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => getComputedStyle(row).visibility === 'visible' && row.getBoundingClientRect().bottom > top + 1)!
    return {id: row.dataset.messageId!, offset: top - row.getBoundingClientRect().top}
  })
  await save('reading-anchor', anchor)
  for (let i = 0; i < 4; i++) {
    await page.getByRole('button', {name: 'Home', exact: true}).click()
    await expect(page.getByRole('heading', {name: 'A readable answer'})).toBeVisible()
    await history(page); await trace()
    await page.getByTestId('instance-' + fixture.long).getByRole('button', {name: /^Open instance of /}).click()
    await expect(feed.locator(`[data-message-id="${anchor.id}"]`)).toBeVisible()
    const frames = (await stop('restore-frames-' + i)).filter(frame => frame.id)
    assert.ok(frames.length > 0)
    assert.ok(frames.every(frame => frame.id === anchor.id && Math.abs(frame.offset! - anchor.offset) <= 3),
      'Every painted restored frame must retain the same message and offset: ' + JSON.stringify({anchor,
        positions: [...new Set(frames.map(frame => JSON.stringify({id: frame.id, offset: frame.offset})))]}))
  }
  // Model a late attachment growing above the visible reader. Its actual DOM
  // measurement must preserve the visible message, even with native anchoring off.
  await feed.evaluate(node => {
    const top = node.getBoundingClientRect().top
    const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].filter(row => getComputedStyle(row).visibility === 'visible' && row.getBoundingClientRect().bottom < top).at(-1)!
    if (!row) throw new Error('The reflow witness needs an overscanned row')
    row.dataset.reflowWitness = 'true'; row.style.paddingBottom = '160px'
  })
  const anchorOffset = () => feed.locator(`[data-message-id="${anchor.id}"]`).evaluate(row =>
    row.closest('[data-testid="conversation-history"]')!.getBoundingClientRect().top - row.getBoundingClientRect().top)
  await page.waitForTimeout(200)
  await expect.poll(async () => Math.abs(await anchorOffset() - anchor.offset)).toBeLessThanOrEqual(3)
  await save('reader-reflow', {anchor, restoredOffset: await anchorOffset()})
  await feed.locator('[data-reflow-witness]').evaluate(node => {node.style.paddingBottom = ''})
  await page.waitForTimeout(200)
  await expect.poll(async () => Math.abs(await anchorOffset() - anchor.offset)).toBeLessThanOrEqual(3)
  const before = await feed.evaluate(node => node.scrollTop)
  const tail = await api.history(fixture.long, AbortSignal.timeout(15000))
  await api.sendInput(fixture.long, {id: 'feed-external', content: 'An external answer while reading'}, AbortSignal.timeout(15000))
  await expect.poll(async () => (await api.history(fixture.long, AbortSignal.timeout(15000))).total).toBeGreaterThan(tail.total + 1)
  assert.ok(Math.abs(await feed.evaluate(node => node.scrollTop) - before) <= 3, 'Incoming output does not steal reading position')
  await latest.click(); await bottom()
  const wideBubble = feed.getByTestId('message-bubble').filter({hasText: 'A wide retained paragraph'})
  const bubbleWidths: {viewport: number; feed: number; bubble: number}[] = []
  for (const width of [1180, 640, 1180]) {
    await page.setViewportSize({width, height: 900}); await bottom()
    const column=await wideBubble.locator('xpath=ancestor::*[@data-testid="conversation-message"]').boundingBox()
    const feedBox=(await feed.boundingBox())!
    const measured = {viewport: width, feed: feedBox.width, bubble: (await wideBubble.boundingBox())!.width}
    expect(column!.width).toBeLessThanOrEqual(724)
    expect(Math.abs(column!.x+column!.width/2-feedBox.x-feedBox.width/2)).toBeLessThanOrEqual(8)
    expect(measured.bubble).toBeLessThanOrEqual(column!.width * .8 + 1)
    expect(measured.bubble).toBeGreaterThan(column!.width * .8 - 1)
    bubbleWidths.push(measured)
  }
  await save('bubble-widths', bubbleWidths)
  await feed.hover({position: {x: 10, y: 250}}); await page.mouse.wheel(0, -700)
  await expect(latest).toBeVisible()
  await composer.fill('Explicit send resumes follow'); await composer.press('Enter'); await bottom()
  await expect(page.getByText('Explicit send resumes follow', {exact: true})).toBeVisible()
  // Focus/copy does not turn following off. Neither does a horizontal gesture.
  await feed.getByRole('button', {name: 'Copy message', exact: true}).last().click()
  await page.mouse.wheel(300, 0)
  await page.mouse.wheel(0, 300)
  await expect(latest).toHaveCount(0)
  await page.setViewportSize({width: 820, height: 650}); await bottom()
  await page.setViewportSize({width: 1180, height: 900}); await bottom()
  await save('follow', {explicitSend: true, copy: true, horizontalWheel: true, endWheel: true, resizing: true})
  for (let i = 1; i <= 6; i++) {
    await api.sendInput(fixture.long, {id: `feed-fragment-${i}`, content: `Feed fragment ${i}`}, AbortSignal.timeout(15000))
    const preview = feed.locator('.berry-prose:visible').last()
    const reveal = preview.getByRole('button', {name: 'Show full answer', exact: true})
    // The consumer now bounds long previews. Explicitly reveal this one to
    // keep testing live growth, then resume following with the ordinary action.
    if (await reveal.count()) {
      await reveal.click()
      if (i <= 3 && await latest.isVisible()) await latest.click()
    }
    await expect(feed.locator('.berry-prose:visible').last()).toContainText(`Feed fragment ${i}`)
    if (i <= 3) await bottom()
    if (i === 3) {
      await feed.hover({position: {x: 10, y: 100}}); await page.mouse.wheel(0, -700)
      await expect(latest).toBeVisible()
    }
    await save('streaming-' + i, await feed.evaluate(node => ({top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight})))
  }
  await expect(latest).toBeVisible()
  // End can land inside a tall preview with no retained row visible. Following
  // must resume there too; a message-only anchor is not proof of user intent.
  await feed.press('End'); await bottom(); await expect(latest).toHaveCount(0)
  await feed.hover({position: {x: 10, y: 100}}); await page.mouse.wheel(0, -700)
  await expect(latest).toBeVisible()
  const reading = await feed.evaluate(node => node.scrollTop)
  await api.sendInput(fixture.long, {id: 'feed-stream-finished', content: 'Finish the streaming answer'}, AbortSignal.timeout(15000))
  await expect(feed.locator('.berry-prose:visible').filter({hasText: 'Feed fragment'})).toHaveCount(0)
  // Completing a provisional preview may shrink the document and clamp its end;
  // it must not initiate a separate animated trip through the retained history.
  assert.ok(await feed.evaluate(node => node.scrollTop) <= reading + 3)
  if (await latest.isVisible()) await latest.click()
  await bottom()
  await trace()
  const pagingReads: {start: number; end: number; total: number; positions: number[]}[] = []
  page.on('response', response => {
    if (new URL(response.url()).pathname.endsWith('/history')) void response.json().then((value: HistoryPage) => {
      pagingReads.push({start: value.start, end: value.end, total: value.total, positions: value.records.map(record => record.position)})
    }).catch(() => {})
  })
  const previousFirst = Number(await feed.locator('[data-message-id]:visible').first().getAttribute('data-position'))
  await feed.hover({position: {x: 10, y: 100}}); await page.mouse.wheel(0, -100000)
  try {await expect.poll(async () => Number(await feed.locator('[data-message-id]:visible').first().getAttribute('data-position'))).toBeLessThan(previousFirst)}
  catch (error) {
    await stop('pagination-failure-frames')
    await save('paging-failure', {previousFirst, pages: pagingReads, geometry: await feed.evaluate(node => ({
      top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight, focused: document.hasFocus(),
      rows: [...node.querySelectorAll<HTMLElement>('[data-message-id]')].map(row => ({id: row.dataset.messageId, position: row.dataset.position,
        visibility: getComputedStyle(row).visibility, top: row.getBoundingClientRect().top - node.getBoundingClientRect().top})),
    }))})
    throw error
  }
  await expect(latest).toBeVisible()
  const pagedAnchor = await feed.evaluate(node => {
    const top = node.getBoundingClientRect().top
    return [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => getComputedStyle(row).visibility === 'visible'
      && row.getBoundingClientRect().bottom > top + 1)!.dataset.messageId!
  })
  const anchorRow = () => feed.locator('[data-message-id=' + JSON.stringify(pagedAnchor) + ']')
  const topOffset = () => anchorRow().evaluate(row =>
    row.closest('[data-testid="conversation-history"]')!.getBoundingClientRect().top - row.getBoundingClientRect().top)
  const savedTopOffset = await topOffset()
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await openLong()
  await expect(anchorRow()).toBeVisible()
  await expect.poll(async () => Math.abs(await topOffset() - savedTopOffset)).toBeLessThanOrEqual(3)
  // Reopening can load a different bounded window around the same message;
  // absolute scrollTop is deliberately not the bookmark identity.
  const pagedFirst = Number(await feed.locator('[data-message-id]:visible').first().getAttribute('data-position'))
  await feed.hover({position: {x: 10, y: 100}}); await page.mouse.wheel(0, -100000)
  await expect.poll(async () => Number(await feed.locator('[data-message-id]:visible').first().getAttribute('data-position'))).toBeLessThan(pagedFirst)
  await expect(page.getByRole('button', {name: 'Earlier messages', exact: true})).toHaveCount(0)
  await stop('pagination-frames')
  await latest.click(); await bottom()
  // A browser focus/layout correction can reach the end after an upward
  // reading gesture. That programmatic movement must not resume following.
  await feed.hover({position: {x: 10, y: 200}}); await page.mouse.wheel(0, -300)
  await expect(latest).toBeVisible()
  await feed.evaluate(node => node.scrollTo({top: node.scrollHeight}))
  await bottom()
  await expect(latest).toBeVisible()
  await feed.hover({position: {x: 10, y: 200}}); await page.mouse.wheel(0, 300)
  await expect(latest).toHaveCount(0); await bottom()
  await save('reading-intent', {upwardGestureSurvivesProgrammaticEnd: true, downwardGestureAtEndResumesFollow: true})
  // Check asynchronous diagram sizing separately: its late measurements may
  // legitimately restore a reading bookmark after a synthetic scrollTo.
  await composer.fill('Show diagrams'); await composer.press('Enter')
  const revealDiagrams = async () => {
    const answer = feed.locator('.berry-prose:visible').filter({hasText: 'Diagrams in a conversation'}).last()
    await expect(answer).toBeVisible()
    const reveal = answer.getByRole('button', {name: 'Show full answer', exact: true})
    if (await reveal.count()) await reveal.click()
    if (await latest.isVisible()) await latest.click()
  }
  await revealDiagrams()
  await expect(page.getByRole('figure', {name: 'Mermaid diagram', exact: true})).toHaveCount(5)
  await bottom()
  await page.waitForTimeout(700); await bottom()
  // A loading iframe must not paint its default white document into a dark feed.
  const frames = await feed.locator('iframe').evaluateAll(nodes => nodes.map(node => ({
    visibility: getComputedStyle(node).visibility, scheme: getComputedStyle(node).colorScheme,
    background: getComputedStyle(node).backgroundColor,
  })))
  assert.ok(frames.every(frame => frame.scheme === 'dark' && frame.background !== 'rgba(0, 0, 0, 0)'))
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await expect(page.getByRole('heading', {name: 'A readable answer'})).toBeVisible()
  await openLong()
  await revealDiagrams()
  await expect(page.getByRole('figure', {name: 'Mermaid diagram', exact: true})).toHaveCount(5)
  await expect(page.getByText('The diagram will appear when its code block is complete.')).toBeVisible()
  await expect.poll(() => feed.locator('iframe').evaluateAll(nodes => nodes.length > 0
    && nodes.every(node => getComputedStyle(node).visibility === 'visible')), {timeout: 20000}).toBe(true)
  await bottom()
  return {opening: true, frameStableRestoration: true, reading: true, explicitSend: true, resizing: true,
    pagination: true, streaming: true, readerReflow: true, readingIntent: true, precisionWheel: true, dynamicDiagrams: true, themedFrames: true, entryLayout: true, rows}
}
