import type {DesktopSession} from '../windows/session.ts'
import {lifeRetrieval} from '../fixtures/life-history-retrieval.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const result = await lifeRetrieval(session.signal, event => session.log.emit('info', 'life.platform.progress', event))
  await session.evidence.json('result', {...result,
    scope: 'Frozen machine implementation on the packaged Windows Node runtime with private FileStore storage. This is not a live Home-model evaluation.'})
}
