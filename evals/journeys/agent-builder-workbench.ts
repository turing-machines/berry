import assert from 'node:assert/strict'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {DesktopSession} from '../windows/session.ts'
import {builderWorkbenchServer} from '../../tests/fixtures/builder-workbench-server.ts'
import {builderWorkbenchUI, followUp, followUpAnswer} from '../../tests/fixtures/builder-workbench-ui.ts'

export default async function run(session: DesktopSession) {
  assert.equal(process.platform,'win32')
  const packaged = await import(pathToFileURL(join(dirname(process.execPath),'../host/adapters/code/javascript.ts')).href)
  const runtime = new packaged.JavaScript()
  const f = await builderWorkbenchServer(new URL(session.page.url()).origin,runtime,{conversation: text => text === followUp
    ? new Promise<{answer: string}>(resolve => setTimeout(() => resolve({answer: followUpAnswer}), 2000)) : undefined})
  const errors: string[] = []
  session.page.on('pageerror',error => errors.push(error.message))
  try {
    await session.connectRemote(f.connection)
    await session.page.setViewportSize({width:1400,height:900})
    await builderWorkbenchUI(session.page,session.expect,async name => session.evidence.save(name,await session.page.screenshot({fullPage:true}),'image/png'),f.releaseVerification,join(f.directory,'workspace'))
    const result = {installations:f.installs().length,errors}
    assert.deepEqual(result,{installations:1,errors:[]})
    await session.evidence.json('result',result)
  } finally {
    try {
      await session.evidence.save('workbench-history.bundle',await f.machine.export(),'application/json')
      await session.capture()
    } finally {await session.close();await f.close();await runtime.close()}
  }
}
