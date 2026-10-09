import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession) {
  const app = session.app, child = app.process()
  const exit = new Promise<{code: number | null; signal: string | null}>(resolve => {
    child.once('exit', (code, signal) => resolve({code, signal}))
  })
  // Close through the application, outside DesktopSession's cleanup owner.
  // Playwright has disposed its dispatcher before session.close observes it.
  await app.close()
  const stopped = await exit
  assert.equal(stopped.code, 0); assert.equal(stopped.signal, null)
  await session.close()
  await session.close()
  await session.evidence.json('result', {pid: child.pid, exit: stopped, cleanupReturned: true})
}
