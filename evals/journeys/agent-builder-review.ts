import assert from 'node:assert/strict'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {DesktopSession} from '../windows/session.ts'
import {builderReviewServer} from '../../tests/fixtures/builder-review-server.ts'
import {builderReviewUI} from '../../tests/fixtures/builder-review-ui.ts'

export default async function run(session: DesktopSession) {
  assert.equal(process.platform,'win32')
  const packaged = await import(pathToFileURL(join(dirname(process.execPath),'../host/adapters/code/javascript.ts')).href)
  const runtime = new packaged.JavaScript()
  const f = await builderReviewServer(new URL(session.page.url()).origin,runtime)
  const errors: string[] = []
  session.page.on('pageerror',error => errors.push(error.message))
  try {
    await session.connectRemote(f.connection)
    await session.page.setViewportSize({width:1200,height:900})
    await builderReviewUI(session.page,session.expect,async name => session.evidence.save(name,await session.page.screenshot({fullPage:true}),'image/png'),f.releaseVerification)
    const result = {feedback:f.feedback.length,installations:f.installs().length,errors}
    assert.deepEqual(result,{feedback:1,installations:1,errors:[]})
    await session.evidence.json('result',result)
  } finally {
    try {
      await session.evidence.save('review-history.bundle',await f.machine.export(),'application/json')
      await session.capture()
    } finally {await session.close();await f.close();await runtime.close()}
  }
}
