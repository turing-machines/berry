import type {DesktopSession} from '../windows/session.ts'
export default async function run(session: DesktopSession) {
  await session.evidence.json('reached', {page: session.page.url()})
  throw new Error('Controlled desktop journey failure')
}
