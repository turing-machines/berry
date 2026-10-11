import {guardWorkload} from './workload.ts'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {builderReviewServer} from '../tests/fixtures/builder-review-server.ts'
import {builderReviewUI} from '../tests/fixtures/builder-review-ui.ts'

await guardWorkload()
const directory = mkdtempSync(join(tmpdir(),'berry-builder-review-ui-'))
console.log(`Builder review UI evidence: ${directory}`)
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs',import.meta.url).href)
const assets = await serveAssets(resolve('clients/app/dist'),0), fixture = await builderReviewServer(assets.url)
const {chromium,expect} = createRequire(resolve('clients/app/package.json'))('@playwright/test')
const browser = await chromium.launch({headless:true,channel:'chromium'}), page = await browser.newPage({viewport:{width:1200,height:900}})
const errors: string[] = []
page.on('pageerror',(error: Error) => errors.push(error.message))
page.setDefaultTimeout(30000)
try {
  await page.addInitScript((connection: unknown) => {
    Object.assign(window,{berry:{connection:async () => connection,savedConnection:async () => connection,saveConnection:async () => {},
      view:{id:'builder-review',dedicated:false},onDestination:() => () => {},onResume:() => () => {},onStartup:() => () => {},notify:async () => false,browser:{present:async () => {}}}})
  },fixture.connection)
  await page.goto(assets.url)
  await builderReviewUI(page,expect,name => page.screenshot({path:join(directory,name),fullPage:true}),fixture.releaseVerification)
  assert.equal(fixture.feedback.length,1)
  assert.equal(fixture.installs().length,1)
  assert.deepEqual(errors,[])
  writeFileSync(join(directory,'history.bundle'),await fixture.machine.export())
  writeFileSync(join(directory,'verified.json'),JSON.stringify({feedback:fixture.feedback.length,installations:fixture.installs().length,errors},null,2))
  console.log('PASS: independent checks, retained document across agent switching, permission removal/addition, conversation feedback, reload and narrow layout')
} catch (error) {
  await page.screenshot({path:join(directory,'failure.png'),fullPage:true}).catch(() => {})
  writeFileSync(join(directory,'failure.txt'),await page.locator('body').ariaSnapshot())
  writeFileSync(join(directory,'history.bundle'),await fixture.machine.export())
  throw error
}
finally {writeFileSync(join(directory,'page-errors.json'),JSON.stringify(errors));await browser.close();await fixture.close();await assets.close()}
