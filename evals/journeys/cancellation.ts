import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'

export default async function cancellation(session: DesktopSession) {
  await session.connectLocal()
  await session.evidence.json('cancellation-ready', {waiting: true})
  await writeFile(join(session.profile, 'cancellation-ready'), 'ready')
  await delay(120000, undefined, {signal: session.signal})
}
