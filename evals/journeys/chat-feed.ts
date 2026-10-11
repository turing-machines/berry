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
