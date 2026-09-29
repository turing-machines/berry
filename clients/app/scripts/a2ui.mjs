import {chromium,expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
const config=JSON.parse(readFileSync(process.argv[2],'utf8')),profile=join(config.artifacts,'browser-profile'),errors=[]
let browser,page
async function open(){
  browser=await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',viewport:{width:1140,height:900}})
  page=await browser.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message))
  await page.goto(config.client)
  await page.getByRole('textbox',{name:'Machine address',exact:true}).fill(config.machine)
  await page.getByRole('textbox',{name:'Access token',exact:true}).fill(config.token)
  await page.getByRole('button',{name:'Connect',exact:true}).click()
  await expect(page.getByText('Before the form',{exact:true})).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('button',{name:'Open interface: Declarative notes',exact:true}).click()
  return page.frameLocator('iframe[title="Declarative notes"]')
}
try{
  let form=await open()
  await expect(form.getByRole('button',{name:'Save note',exact:true})).toBeEnabled()
  await form.getByLabel('Note',{exact:true}).fill('one retained event')
  await form.getByLabel('Confirmed',{exact:true}).check()
  const frame=page.frames().find(f=>f!==page.mainFrame())
  assert.equal(await frame.evaluate(()=>globalThis.injected),undefined)
  assert.equal(await frame.evaluate(()=>{try{return parent.document.body.innerText}catch(e){return e.name}}),'SecurityError')
  assert.deepEqual((await frame.evaluate(()=>berryUI.interactions())).items,[])
  await form.getByRole('button',{name:'Save draft',exact:true}).click()
  await expect(form.getByRole('status')).toHaveText('Draft saved')
  let intercepted=false
  await page.route('**/resources/ui',async route=>{
    const body=route.request().postDataJSON()
    if(intercepted || body?.operation!=='act')return route.continue()
    intercepted=true;await route.fetch();await route.abort('failed')
  })
  await form.getByRole('button',{name:'Save note',exact:true}).click()
  await expect(form.getByRole('button',{name:'Recover pending action',exact:true})).toBeVisible()
  const retained=await frame.evaluate(()=>berryUI.pending())
  assert.equal(retained.length,1)
  const originalInput=retained[0].input
  assert.equal(originalInput.message.action.context.note,'one retained event')
  await page.screenshot({path:join(config.artifacts,'pending.png')})
  await browser.close()
  form=await open()
  await expect(form.getByRole('button',{name:'Recover pending action',exact:true})).toBeVisible()
  await expect(form.getByRole('button',{name:'Save note',exact:true})).toBeDisabled()
  await form.getByRole('button',{name:'Load draft',exact:true}).click()
  await expect(form.getByLabel('Note',{exact:true})).toHaveValue('one retained event')
  await expect(form.getByLabel('Confirmed',{exact:true})).toBeChecked()
  await form.getByLabel('Note',{exact:true}).fill('changed after original submission')
  await form.getByRole('button',{name:'Recover pending action',exact:true}).click()
  await expect(form.getByRole('status')).toContainText('completed')
  await expect(form.getByRole('button',{name:'Save note',exact:true})).toBeEnabled()
  const reopened=page.frames().find(f=>f!==page.mainFrame())
  assert.deepEqual(await reopened.evaluate(()=>berryUI.pending()),[])
  const actions=await reopened.evaluate(()=>berryUI.interactions())
  assert.equal(actions.items.length,1)
  const result=await reopened.evaluate(id=>berryUI.inspectInteraction(id),actions.items[0].interactionId)
  assert.deepEqual(result.outcome.content.value,[originalInput])
  assert.deepEqual(errors,[])
  await page.screenshot({path:join(config.artifacts,'completed.png')})
  writeFileSync(join(config.artifacts,'report.json'),JSON.stringify({passed:true,errors,action:originalInput.message,checks:['isolated form','no passive actions','literal hostile text','durable draft','lost reply','browser restart','exact event replay','one durable effect']},null,2))
}finally{await browser?.close()}
