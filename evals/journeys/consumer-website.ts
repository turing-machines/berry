import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {Execution} from '../../server/protocol.ts'
import type {Json} from '../../machine/memory/value.ts'
import {browse, current, latest, outputs, receiving, served, watch} from './consumer.ts'

// The owner's original request (2026-10-15). A consumer types it once on the
// home screen and gets a working site: no setup, access card or follow-up
// message is part of the job.
const request = 'сделай мне сайт в стиле бегущий по лезвию 2049, ассеты сделай сгенериурй фотореалистичные, на главное на фоне видео зацикленное должно быть на первом экране'
const nudge = 'Decide the details yourself and finish the site.'

type Calls = Awaited<ReturnType<DesktopSession['api']['calls']>>['calls']
const text = (value: Json | undefined) => JSON.stringify(value ?? null)
// The Assistant's generation tools for this assembly.
const media = (calls: Calls, kind: 'image' | 'video') => calls.filter(call => call.status === 'completed'
  && (kind === 'image' ? /nano-banana|image/ : /seedance|video|clip/).test(call.name ?? ''))

export default async function run(session: DesktopSession) {
  const {page, expect, signal} = session
  await session.connectLocal()
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  // Every section starts on the home screen, the Assistant's conversation.
  const section = session.sections(async () => {
    await page.setViewportSize({width: 1280, height: 860})
    await page.reload()
    await page.getByRole('button', {name: 'Home', exact: true}).click({timeout: 30000})
    await expect(composer).toBeEditable()
  })
  await page.setViewportSize({width: 1280, height: 860})
  let sessionId: string | undefined, started = 0, firstTurnMs: number | undefined, followUps = 0, after = 0
  const finished = (after: number) => (view: Execution) =>
    view.status === 'idle' && view.calls.every(call => call.outcome !== null) && outputs(view).some(record => record.sequence > after)
  const ask = await section('Request', async () => {
    await session.step('Open the home screen', async () => {
      await page.getByRole('button', {name: 'Home', exact: true}).click()
      await expect(composer).toBeEditable()
    })
    await session.step('Type the request', async () => {
      await composer.fill(request)
      await expect(composer).toHaveValue(request)
      // Typing does not take the suggestions away; sending does.
      await expect(page.getByRole('button', {name: 'Plan my week', exact: true})).toBeVisible()
    })
    await session.evidence.json('requests/request', {content: request})
    // The answer is what follows the conversation's last output before the request.
    const marks = new Map<string, number>()
    for (const item of (await session.api.sessions(signal)).filter(item => item.name === 'assistant'))
      marks.set(item.id, latest(await session.api.inspect(item.executionId, signal)))
    await session.step('Send the request', async () => {
      await page.getByRole('button', {name: 'Send', exact: true}).click()
      started = Date.now()
      sessionId = await receiving(session, 'assistant', 'бегущий по лезвию')
    })
    after = marks.get(sessionId!) ?? 0
  })
  const built = ask && await section('Building the site', async () => {
    await watch(session, sessionId!, finished(after), {early: 'Watch the Assistant work for 30 seconds', later: 'Watch the Assistant work for 2 minutes', ready: 'Wait until the site is ready'})
    firstTurnMs = Date.now() - started
    if (!await served(session)) {
      followUps++
      after = latest(await current(session, sessionId!))
      await session.evidence.json('requests/nudge', {content: nudge})
      await session.step('Ask the Assistant to finish the site', async () => {
        await composer.fill(nudge)
        await page.getByRole('button', {name: 'Send', exact: true}).click()
      })
      await session.step('Wait for the site after asking again', async () => {
        await session.wait(() => current(session, sessionId!), finished(after))
      })
    }
    const result = await served(session)
    assert.ok(result, 'The Assistant finished without a running site')
    // The finished site takes the side panel whole; the files stay one tap away.
    await expect(page.getByTitle(result.name, {exact: true})).toBeVisible()
    await expect(page.getByLabel('Workspace files', {exact: true})).toHaveCount(0)
  })
  const service = sessionId ? await served(session) : undefined
  const site: Record<string, Json> = {url: service?.observation?.url ?? null}
  const shown = service && await section('The site', async () => {
    const url = service.observation!.url!
    const browser = await browse(session, {width: 1440, height: 900})
    site.errors = browser.errors
    await session.step('Open the site', async () => {
      await browser.page.goto(url, {waitUntil: 'domcontentloaded'})
      await browser.page.waitForFunction(() => [...document.images].some(image => image.complete && image.naturalWidth >= 256)
        && [...document.querySelectorAll('video')].some(video => video.readyState >= 2 && video.videoWidth >= 256), undefined, {timeout: 60000})
    }, browser.page)
    await session.step('Watch the background video', async () => {
      const playback = await browser.page.evaluate(async () => {
        const video = [...document.querySelectorAll('video')].find(item => item.videoWidth >= 256)!, before = video.currentTime
        await new Promise(resolve => setTimeout(resolve, 1500))
        return {before, after: video.currentTime, paused: video.paused, loop: video.loop, muted: video.muted}
      })
      site.playback = playback
      assert.ok(playback.after !== playback.before && !playback.paused, 'The background video does not play')
    }, browser.page)
    await session.evidence.save('site-desktop.png', await browser.page.screenshot({fullPage: true}), 'image/png')
    await session.step('Scroll through the site', () => browser.page.evaluate(() => window.scrollTo({top: (document.documentElement.scrollHeight - innerHeight) / 2, behavior: 'instant'})), browser.page)
    await session.step('Reach the end of the site', () => browser.page.evaluate(() => window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'})), browser.page)
    await session.step('View the site on a phone', async () => {
      await browser.page.setViewportSize({width: 390, height: 844})
      await browser.page.evaluate(() => window.scrollTo({top: 0, behavior: 'instant'}))
      site.overflow = await browser.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
    }, browser.page)
    await session.evidence.save('site-mobile.png', await browser.page.screenshot({fullPage: true}), 'image/png')
  })
  // The acceptance of the API journey this replaces: one message yields a
  // served page with a looping, autoplaying generated video and generated images.
  const calls = sessionId ? (await session.api.calls(sessionId, signal, 'threads')).calls : []
  if (site.url) {
    const response = await fetch(site.url as string, {signal})
    const html = await response.text()
    site.status = response.status
    site.html = html.slice(0, 200000)
    const video = /<video\b[^>]*>/i.exec(html)?.[0] ?? ''
    site.video = video
    site.loop = /\bloop\b/i.test(video) && /\bautoplay\b/i.test(video)
    const references = [...new Set([...html.matchAll(/(?:src|href|poster)=["']([^"'#?]+\.(?:png|jpe?g|webp|mp4|webm))["']|url\(["']?([^"')]+\.(?:png|jpe?g|webp))["']?\)/gi)]
      .map(match => match[1] ?? match[2]!))]
    const assets = []
    for (const reference of references) {
      const asset = await fetch(new URL(reference, site.url as string), {signal})
      assets.push({reference, status: asset.status, type: asset.headers.get('content-type'), bytes: (await asset.arrayBuffer()).byteLength})
    }
    site.assets = assets
  }
  const model = calls.filter(call => call.name === 'generate')
  const result = {
    firstTurnMs: firstTurnMs ?? null, totalMs: started ? Date.now() - started : null, followUps,
    modelCalls: model.length, toolCalls: calls.length - model.length,
    catalogReads: calls.filter(call => call.name === 'machine.catalog.read').length,
    images: media(calls, 'image').length, videos: media(calls, 'video').length,
    accessCards: calls.filter(call => /AgentPermissions/.test(text(call.outcome?.content))).length,
    sections: {ask, built: !!built, shown: !!shown}, site,
  }
  await session.evidence.json('result', result)
  const assets = (site.assets ?? []) as {type: string | null; status: number; bytes: number}[]
  const ok = (kind: string) => assets.some(asset => asset.status === 200 && asset.type?.startsWith(kind) && asset.bytes > 10000)
  await session.evidence.json('acceptance', {passed: followUps === 0 && result.accessCards === 0 && site.status === 200
    && site.loop === true && ok('image/') && ok('video/') && result.images > 0 && result.videos > 0 && result.catalogReads <= 1, ...result})
}
