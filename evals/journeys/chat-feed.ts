import {randomUUID} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {clientUXFixture} from '../../tests/fixtures/client-ux.ts'
import {conversationFeedJourney} from '../../tests/fixtures/conversation-feed-ui.ts'
import {Api} from '../../clients/shared/api.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const local = session.api
  const account: HostChannel = {name: 'account', read: async signal => await local.resource('account', signal) as Json,
    send: async (value, signal) => await local.resource('account', signal, value) as Json,
    async *subscribe(signal) {for await (const value of local.observe('account', signal)) yield value as Json}}
  const token = randomUUID() + randomUUID()
  const fixture = await clientUXFixture(account, new URL(session.page.url()).origin, token)
  try {
    await session.connectRemote({url: fixture.url, token, sameHost: true})
    await session.page.emulateMedia({colorScheme: 'dark'})
    await session.page.setViewportSize({width: 1180, height: 900})
    // This journey drives native wheel input. Establish an actual foreground
    // window: CDP's emulated page focus can stay true while Windows occludes it.
    // Do not disable the packaged renderer's background throttling.
    const window = await session.app.browserWindow(session.page)
    await session.evidence.json('native-window-before-input', await window.evaluate(window => ({
      visible: window.isVisible(), focused: window.isFocused(), minimized: window.isMinimized(), bounds: window.getBounds(),
    })))
    await window.evaluate(window => {if (window.isMinimized()) window.restore(); window.show(); window.focus()})
    await session.expect.poll(() => window.evaluate(window => window.isFocused())).toBe(true)
    const frames = await session.page.evaluate(() => new Promise<number[]>(resolve => {
      const times: number[] = []
      let frame: number
      const timeout = setTimeout(() => {cancelAnimationFrame(frame); resolve(times)}, 2000)
      const sample = (at: number) => {
        times.push(at)
        if (times.length === 12) {clearTimeout(timeout); resolve(times)}
        else frame = requestAnimationFrame(sample)
      }
      frame = requestAnimationFrame(sample)
    }))
    await session.evidence.json('native-input-frames', frames)
    session.expect(frames.length, 'Native input requires a rendering foreground window').toBe(12)
    const result = await conversationFeedJourney(session.page, session.expect, new Api({url: fixture.url, token}, fetch), fixture,
      (name, value) => session.evidence.json(name, value))
    await session.evidence.json('result', result)
    await session.evidence.save('feed.png', await session.page.screenshot(), 'image/png')
  } finally {
    await session.evidence.save('controlled-history.bundle', await fixture.machine.export(), 'application/json')
    // The session's final collector reads its selected API after this journey.
    // Return that ownership before closing the temporary controlled host.
    try {await session.attachLocal()}
    finally {await fixture.server.close()}
  }
}
