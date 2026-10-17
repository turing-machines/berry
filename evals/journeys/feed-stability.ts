import {randomUUID} from 'node:crypto'
import type {Locator} from '../../clients/app/node_modules/playwright-core/index.js'
import type {DesktopSession} from '../windows/session.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {Api} from '../../clients/shared/api.ts'
import {clientUXFixture} from '../../tests/fixtures/client-ux.ts'
import {history} from '../../tests/fixtures/client-navigation.ts'

// The feed under the gestures people actually make: a touchpad's many small
// steps over an embedded document, from the end while answers keep arriving,
// and the stillness after a long jump into history. It records every position
// so a fight between the reader and the feed shows as a step against the
// gesture, and a moving page as drift without input.
export default async function run(session: DesktopSession) {
  const {page, expect} = session
  await session.connectLocal()
  const local = session.api
  const account: HostChannel = {name: 'account', read: async signal => await local.resource('account', signal) as Json,
    send: async (value, signal) => await local.resource('account', signal, value) as Json,
    async *subscribe(signal) {for await (const value of local.observe('account', signal)) yield value as Json}}
  const token = randomUUID() + randomUUID(), f = await clientUXFixture(account, new URL(page.url()).origin, token)
  const api = new Api({url: f.url, token}, fetch)
  try {
    await session.connectRemote({url: f.url, token, sameHost: true})
    await page.setViewportSize({width: 1180, height: 900})
    const composer = page.getByRole('textbox', {name: 'Message', exact: true})
    const list = page.locator('[data-testid="conversation-history"]:visible')
    // Distance from the oldest loaded content, whichever way the feed lays out.
    const position = () => list.evaluate(node => {
      const reversed = getComputedStyle(node).flexDirection === 'column-reverse', range = node.scrollHeight - node.clientHeight
      const top = reversed ? range + node.scrollTop : node.scrollTop
      return {top, height: node.scrollHeight, view: node.clientHeight, gap: range - top}
    })
    const atEnd = async () => (await position()).gap <= 4
    // Which messages the window holds, to tell paging from movement.
    const held = () => page.locator('[data-testid="conversation-message"]').evaluateAll(rows => ({rows: rows.length,
      first: rows[0]?.getAttribute('data-position'), last: rows.at(-1)?.getAttribute('data-position')}))
    // A renderer that stops answering is a failure of its own: each read is
    // bounded, and the trace so far is kept as evidence.
    const bounded = <T>(work: Promise<T>, what: string) => Promise.race([work,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`The page did not answer: ${what}`)), 5000))])
    // Small steps at frame pace, as a touchpad sends them, over the given
    // place: its middle, or the feed's own margin beside the column of messages.
    const glide = async (name: string, over: Locator, delta: number, steps: number, margin = false) => {
      const box = (await over.boundingBox())!
      await page.mouse.move(margin ? box.x + 24 : box.x + box.width / 2, box.y + Math.min(box.height / 2, 200))
      const trace: {top: number; gap: number}[] = [await position()], timing: number[] = []
      try {
        for (let step = 0; step < steps; step++) {
          const started = performance.now()
          await bounded(page.mouse.wheel(0, delta), 'wheel ' + step)
          await page.waitForTimeout(16)
          trace.push(await bounded(position(), 'position ' + step))
          timing.push(Math.round(performance.now() - started))
        }
      } finally {await session.evidence.json('glide-' + name, {trace: trace.map(({top, gap}) => ({top, gap})), timing, held: await held()})}
      return trace
    }
    // A step that moves the page against the gesture by more than a pixel, once
    // the reader has left the end: at the end, following new content is right.
    type Sample = {top: number; gap: number}
    const steps = (trace: readonly Sample[]) => trace.slice(1).map((sample, index) => ({moved: sample.top - trace[index]!.top, reading: trace[index]!.gap > 4}))
    const summary = (trace: readonly Sample[], delta: number) => ({steps: trace.length - 1,
      against: steps(trace).filter(step => step.reading && Math.sign(delta) * step.moved < -1).length,
      travelled: Math.round(steps(trace).reduce((sum, step) => Math.sign(step.moved) === Math.sign(delta) ? sum + Math.abs(step.moved) : sum, 0)),
      first: trace[0]!.top, last: trace.at(-1)!.top})

    await session.step('Open the long conversation at its end', async () => {
      await history(page)
      await page.getByTestId('instance-' + f.long).getByRole('button', {name: /^Open /}).click()
      await expect(composer).toBeEditable()
      await expect.poll(atEnd, {timeout: 15000}).toBe(true)
    })

    // 1. Over an embedded diagram, whose height arrives after it draws, slowly up.
    const diagram = page.locator('iframe[title="Mermaid diagram"]').first()
    await session.step('Ask for diagrams', async () => {
      await composer.fill('Show diagrams')
      await page.getByRole('button', {name: 'Send', exact: true}).click()
      await expect(diagram).toBeVisible({timeout: 30000})
      await expect.poll(atEnd, {timeout: 15000}).toBe(true)
      await diagram.scrollIntoViewIfNeeded()
    })
    // Count the steps the diagram hands to the feed, to tell a lost relay from a still feed.
    await list.evaluate(node => {
      const counter = window as unknown as {relayed: number}
      counter.relayed = 0
      node.addEventListener('berry:reading', () => {counter.relayed++})
    })
    const overDiagram = await session.step('Glide up over the diagram', () => glide('diagram', diagram, -12, 60))
    const relayed = await page.evaluate(() => (window as unknown as {relayed: number}).relayed)

    // 2. From the end, slowly up, while answers keep arriving below.
    await session.step('Return to the latest messages', async () => {
      await page.getByRole('button', {name: 'Latest messages', exact: true}).click()
      await expect.poll(atEnd, {timeout: 15000}).toBe(true)
    })
    let arriving = true, arrived = 0
    const arrivals = (async () => {
      while (arriving) {
        await api.sendInput(f.long, {id: randomUUID(), content: 'An external answer while reading'}, session.signal)
        arrived++
        await new Promise(resolve => setTimeout(resolve, 200))
      }
    })()
    // The renderer's own CPU profile over the arrivals, to tell where a slow step goes.
    const profiler = await page.context().newCDPSession(page)
    await profiler.send('Profiler.enable'); await profiler.send('Profiler.start')
    const fromEnd = await session.step('Glide up from the end while answers arrive', () => glide('end', list, -12, 90, true)).finally(() => {arriving = false})
    const {profile} = await profiler.send('Profiler.stop')
    await session.evidence.json('arrivals-profile', profile as unknown as Json)
    await profiler.detach()
    await arrivals
    await page.waitForTimeout(1500)
    const settled = (await position()).top

    // 3. A long jump into history, then no input at all.
    await session.step('Jump into history', async () => {for (let step = 0; step < 20; step++) {await page.mouse.wheel(0, -400); await page.waitForTimeout(16)}})
    const still: {top: number; height: number; view: number; anchor: number}[] = []
    const started = performance.now()
    while (performance.now() - started < 3000) {
      still.push(await bounded(list.evaluate(node => {
        const top = node.getBoundingClientRect().top
        const first = [...node.querySelectorAll<HTMLElement>('[data-testid="conversation-message"]')]
          .find(row => row.getBoundingClientRect().bottom > top + 1)
        const reversed = getComputedStyle(node).flexDirection === 'column-reverse'
        return {top: reversed ? node.scrollHeight - node.clientHeight + node.scrollTop : node.scrollTop, height: node.scrollHeight, view: node.clientHeight,
          anchor: first ? first.getBoundingClientRect().top - top : NaN}
      }), 'stillness'))
      await page.waitForTimeout(50)
    }
    const thumb = (sample: {top: number; height: number; view: number}) => sample.top / Math.max(1, sample.height - sample.view) * sample.view
    const thumbTravel = still.slice(1).reduce((most, sample, index) => Math.max(most, Math.abs(thumb(sample) - thumb(still[index]!))), 0)
    const anchorDrift = still.slice(1).reduce((most, sample, index) => Math.max(most, Math.abs(sample.anchor - still[index]!.anchor)), 0)

    await session.evidence.json('result', {
      overDiagram: {...summary(overDiagram, -12), relayed},
      fromEnd: {...summary(fromEnd, -12), settled, arrived},
      still: {samples: still.length, thumbTravel, anchorDrift, trace: still},
    })
  } finally {
    // Return capture ownership to the trial's packaged local machine.
    try {
      const local = page.getByRole('button', {name: 'Use local machine', exact: true})
      if (await local.isVisible()) await local.click()
      await session.attachLocal()
    } finally {await f.server.close()}
  }
}
