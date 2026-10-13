import {startupView} from '../../../tests/fixtures/client-navigation.ts'
import {chromium,expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
const config=JSON.parse(readFileSync(process.argv[2],'utf8')),profile=join(config.artifacts,'profile'),errors=[]
let browser,page
async function open(){
  browser=await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',viewport:{width:1140,height:900}})
  page=await browser.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message))
  // The controlled machine and browser run on this host. Preserve that explicit
  // route; a manually entered remote connection cannot mount loopback Apps.
  await page.addInitScript(connection=>{if(window===window.top)sessionStorage.setItem('berry:connection',JSON.stringify(connection))},
    {url:config.machine,token:config.token,sameHost:true})
  await page.goto(config.client)
  await startupView(page)
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('button',{name:'Open interface: MCP notes',exact:true}).click()
  const frame=page.frameLocator('iframe[title="MCP notes"]').frameLocator('iframe[title="MCP App"]')
  await expect(frame.getByRole('button',{name:'Save note',exact:true})).toBeEnabled()
  return frame
}
try{
  let form=await open()
  const frame=page.frames().find(f=>f.parentFrame()?.parentFrame()===page.mainFrame())
  const capabilities=await frame.evaluate(()=>window.capabilities)
  await page.emulateMedia({colorScheme:'dark'})
  await expect.poll(()=>frame.evaluate(()=>window.app.getHostContext().theme)).toBe('dark')
  assert.equal(await frame.evaluate(()=>window.app.getHostContext().styles.variables['--color-text-primary']),'#eee8ec')
  await form.getByLabel('Note',{exact:true}).fill('Unsent theme witness')
  await page.emulateMedia({colorScheme:'light'})
  await expect.poll(()=>frame.evaluate(()=>window.app.getHostContext().theme)).toBe('light')
  await expect(form.getByLabel('Note',{exact:true})).toHaveValue('Unsent theme witness')
  assert.ok(capabilities.serverTools)
  await expect.poll(()=>frame.evaluate(()=>window.initialInput)).toEqual({arguments:{note:'initial data'}})
  await expect.poll(()=>frame.evaluate(()=>window.initialResult?.structuredContent)).toEqual({note:'initial data'})
  assert.equal(capabilities.message,undefined);assert.equal(capabilities.updateModelContext,undefined)
  assert.equal(capabilities.sampling,undefined)
  assert.deepEqual(capabilities.sandbox.csp.connectDomains,[])
  assert.equal(await frame.evaluate(()=>{try{return top.document.body.innerText}catch(e){return e.name}}),'SecurityError')
  assert.equal(await frame.evaluate(async()=>{
    document.querySelector('meta[http-equiv="Content-Security-Policy"]').remove()
    try{await fetch(new URL('sdk.js',document.baseURI));return 'escaped'}catch{return 'blocked'}
  }),'blocked','Removing the inner meta element cannot relax its processed CSP')
  // Probe the host directly, bypassing the App SDK's client-side capability
  // checks: unsupported methods must not gain ambient owner authority.
  for(const method of ['ui/message','ui/update-model-context','ui/open-link','resources/read','sampling/createMessage']){
    const reply=await frame.evaluate(method=>new Promise((resolve,reject)=>{
      const id='negative:'+method
      const receive=event=>{if(event.source===parent && event.data?.id===id){clearTimeout(timer);window.removeEventListener('message',receive);resolve(event.data)}}
      const timer=setTimeout(()=>{window.removeEventListener('message',receive);reject(Error('Missing host refusal'))},2000)
      window.addEventListener('message',receive)
      parent.postMessage({jsonrpc:'2.0',id,method,params:{}},'*')
    }),method)
    assert.ok(reply.error,method+' must be refused by the host')
  }
  await form.getByLabel('Note',{exact:true}).fill('official SDK note')
  await form.getByRole('button',{name:'Save note',exact:true}).click()
  await expect(form.locator('#result')).toContainText('official SDK note')
  assert.equal((await frame.evaluate(()=>window.lastResult)).isError,false)
  await form.getByRole('button',{name:'Try ungranted tool',exact:true}).click()
  await expect(form.locator('#result')).toContainText('not granted')
  await form.getByLabel('Note',{exact:true}).fill('survives lost reply')
  let intercepted=false
  await page.route('**/resources/ui',async route=>{
    const body=route.request().postDataJSON()
    if(intercepted || body?.operation!=='act' || body.action!=='save')return route.continue()
    intercepted=true;await route.fetch();await route.abort('failed')
  })
  await form.getByRole('button',{name:'Save note',exact:true}).click()
  await expect(form.locator('#result')).not.toContainText('not granted')
  await page.screenshot({path:join(config.artifacts,'lost-reply.png')})
  await browser.close()
  form=await open()
  // Recovery uses the original Berry receipt, not a new SDK request after reload.
  const recover=page.getByRole('button',{name:'Recover action: save',exact:true})
  await expect(recover).toHaveCount(2)
  await recover.last().click()
  await expect(page.getByText(/survives lost reply/).last()).toBeVisible()
  await page.screenshot({path:join(config.artifacts,'recovered.png')})
  assert.deepEqual(errors,[])
  writeFileSync(join(config.artifacts,'report.json'),JSON.stringify({passed:true,errors,capabilities,checks:['official SDK handshake','native tool result','capability refusal','raw host-method refusals','isolated origin','lost response','restart recovery']},null,2))
}catch(error){
  if(page){await page.screenshot({path:join(config.artifacts,'failure.png')});writeFileSync(join(config.artifacts,'failure.txt'),await page.locator('body').innerText())}
  throw error
}finally{await browser?.close()}
