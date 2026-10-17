import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
import {stringify} from 'yaml'
import {buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {buildFile} from '../../composition/build.ts'
import {HostComponents} from '../../composition/components.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Api} from '../../clients/shared/api.ts'
import type {Json} from '../../machine/memory/value.ts'

// Real UI, real State and optional paid vision inference on an isolated ordinary
// machine. Nothing is written to the user's personal diary by this witness.
const directory=mkdtempSync(join(tmpdir(),'berry-plate-'))
const source=fileURLToPath(new URL('./package.yaml',import.meta.url))
const grants=["machine.state.read","machine.state.write",'openrouter-deepseek-v4.1-flash','openrouter-deepseek-v4.1-flash-stream','openrouter-minimax-m3']
const assemblyPath=join(directory,'machine.yaml')
writeFileSync(assemblyPath,stringify({models:{preference:grants.slice(2)},
  packages:{"berry/openrouter": {version: "2"}},
  capabilities:grants.slice(0,2),entry:null,permissions:grants,limits:{calls:64,steps:256,concurrency:2,timeout:300000}}))
const installed=await new HostComponents().open()
const {machine,assembly}=await openAssembly(join(directory,'machine.sqlite'),await buildAssembly(assemblyPath),installed,
  {openrouter:process.env.OPENROUTER_API_KEY??''},fetch,installed.code)
const {serveAssets}=await import(new URL('../../clients/desktop/assets.mjs',import.meta.url).href)
const assets=await serveAssets(resolve('clients/app/dist'),0)
const host=new Host(machine,{clientOrigin:assets.url,entry:assembly.entry,limits:assembly.limits,token:'p'.repeat(48)},new SystemClock(),installed.channels(machine))
const browser=await chromium.launch({headless:true,channel:'chromium'})
const signal=new AbortController().signal
let inspectedPage: import('playwright-core').Page | undefined
try {
  const api=new Api({url:await host.listen(),token:'p'.repeat(48)},fetch)
  const built=await api.admit(await buildFile(source, ["machine.state.read", "machine.state.write"]),signal),prepared=await api.prepare(built,grants,signal)
  await api.selectInstallation('plate',0,prepared.root,signal)
  const outer=await browser.newPage({viewport:{width:1320,height:1150}})
  inspectedPage=outer
  const errors:string[]=[]
  outer.on('pageerror',error=>errors.push(error.message))
  outer.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
  await outer.goto(assets.url)
  await outer.getByRole('textbox',{name:'Machine address',exact:true}).fill(api.url)
  await outer.getByRole('textbox',{name:'Access token',exact:true}).fill('p'.repeat(48))
  await outer.getByRole('button',{name:'Connect',exact:true}).click()
  await outer.getByRole('button',{name:'Agents',exact:true}).click()
  assert.equal(await outer.getByRole('button',{name:'Remove diary',exact:true}).count(),0)
  await outer.getByRole('button',{name:'Open Plate · Food diary',exact:true}).click()
  await outer.locator('iframe[title="Plate · Food diary"]').waitFor()
  const element=await outer.locator('iframe[title="Plate · Food diary"]').elementHandle()
  let page=(await element!.contentFrame())!
  await page.getByRole('button',{name:'+ Add manually',exact:true}).waitFor()
  await page.waitForFunction(()=>!(document.getElementById('manual') as HTMLButtonElement).disabled)
  const wheel = async (label:string) => {
    const metrics=await page.evaluate(()=>({height:document.scrollingElement!.scrollHeight,viewport:innerHeight,top:scrollY}))
    assert.ok(metrics.height>metrics.viewport,`${label}: the application must overflow`)
    const frame=await outer.locator('iframe[title="Plate · Food diary"]').boundingBox()
    assert.ok(frame)
    await outer.mouse.move(frame.x+frame.width/2,frame.y+Math.min(180,frame.height/2))
    for(let i=0;i<8;i++)await outer.mouse.wheel(0,24)
    await page.waitForFunction(top=>scrollY>top+20,metrics.top,{timeout:5000})
    await outer.mouse.wheel(0,-10000)
    await page.waitForFunction(()=>scrollY===0,undefined,{timeout:5000})
  }
  await outer.getByRole('textbox',{name:'Message',exact:true}).focus()
  await wheel('conversation focused')
  const splitter=outer.getByRole('separator',{name:'Resize dock',exact:true})
  const separator=await splitter.boundingBox()
  assert.ok(separator)
  await outer.mouse.move(separator.x+4,separator.y+150)
  await outer.mouse.down()
  await outer.mouse.move(separator.x-50,separator.y+150,{steps:8})
  await outer.mouse.up()
  await wheel('after splitter drag')
  await outer.getByRole('button',{name:'Activity',exact:true}).click()
  await outer.getByRole('button',{name:'Interface',exact:true}).click()
  await outer.locator('iframe[title="Plate · Food diary"]').waitFor()
  const reopened=await outer.locator('iframe[title="Plate · Food diary"]').elementHandle()
  // The dock owns its mounted frame; switching panels creates another mount.
  assert.ok(reopened)
  page=(await reopened.contentFrame())!
  await page.waitForFunction(()=>{const button=document.getElementById('manual') as HTMLButtonElement|null;return button&&!button.disabled})
  await wheel('after switching panels')
  await page.getByRole('button',{name:'+ Add manually',exact:true}).click()
  const editor=page.locator('#editor')
  await editor.getByLabel('Meal name',{exact:true}).fill('Greek yogurt')
  for(const [label,value] of [['Calories, kcal','190'],['Protein, g','20'],['Fat, g','6'],['Carbs, g','14']]) await editor.getByLabel(label!,{exact:true}).fill(value!)
  await editor.getByRole('button',{name:'Save',exact:true}).click()
  await page.waitForFunction(()=>document.getElementById('total')?.textContent==='190')
  await page.goto(page.url())
  await page.waitForFunction(()=>document.getElementById('total')?.textContent==='190')
  await page.getByRole('button',{name:'Edit',exact:true}).click()
  await editor.getByLabel('Calories, kcal',{exact:true}).fill('210')
  await editor.getByRole('button',{name:'Save',exact:true}).click()
  await page.waitForFunction(()=>document.getElementById('total')?.textContent==='210')
  await page.getByRole('button',{name:'Set a target',exact:true}).click()
  await page.locator('#goal-dialog').getByLabel('Calories',{exact:true}).fill('2200')
  await page.locator('#goal-dialog').getByRole('button',{name:'Save',exact:true}).click()
  await page.waitForFunction(()=>document.getElementById('percent')?.textContent==='10%')
  const call=async(input:Json)=>{
    const {executionId:id}=await api.invoke(prepared.root,'diary',crypto.randomUUID(),signal,input)
    return machine.run(id)
  }
  const saved=await call({action:'read'})
  assert.equal(saved.status,'completed')
  const data=saved.content as {version:number;entries:{id:string}[]}
  const conflict=await call({action:'remove',id:data.entries[0]!.id,version:0})
  assert.equal(conflict.status,'failed')
  assert.equal((await call({action:'save',id:'invalid',date:'2026-02-30',version:data.version,record:{title:'No',calories:1,protein:1,fat:1,carbs:1}})).status,'failed')
  assert.equal(machine.executions.flatMap(e=>e.calls).filter(c=>c.target?.definition.name==='generate').length,0)
  await page.getByLabel('Food photo',{exact:true}).setInputFiles({name:'note.txt',mimeType:'text/plain',buffer:Buffer.from('not a photo')})
  assert.match(await page.locator('#notice').innerText(),/Choose a JPEG/)
  const photo=process.argv[2]
  if(photo){
    await page.getByLabel('Food photo',{exact:true}).setInputFiles(photo)
    await page.waitForFunction(()=>!(document.getElementById('analyze') as HTMLButtonElement).disabled)
    await page.getByRole('button',{name:'Analyze & save ↗',exact:true}).click()
    await page.waitForFunction(()=>document.getElementById('entry-count')?.textContent==='2'||document.querySelector('#notice.error')?.textContent,undefined,{timeout:300000})
    assert.equal(await page.locator('#entry-count').innerText(),'2',await page.locator('#notice').innerText())
    await page.goto(page.url())
    await page.waitForFunction(()=>document.getElementById('entry-count')?.textContent==='2')
  }
  await outer.screenshot({path:join(directory,'desktop.png'),fullPage:true})
  const download=outer.waitForEvent('download')
  await page.getByRole('button',{name:'Export diary',exact:true}).click()
  await (await download).saveAs(join(directory,'diary.json'))
  const nutrition=JSON.parse(readFileSync(join(directory,'diary.json'),'utf8'))
  assert.equal(nutrition.entries.length,photo?2:1)
  await outer.setViewportSize({width:390,height:844})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
  await outer.screenshot({path:join(directory,'mobile.png'),fullPage:true})
  await page.locator('.meal').last().getByRole('button',{name:'Delete',exact:true}).click()
  await page.locator('#delete-dialog').getByRole('button',{name:'Delete',exact:true}).click()
  await page.waitForFunction(n=>document.getElementById('entry-count')?.textContent===String(n),photo?1:0)
  assert.deepEqual(errors,[])
  const report={directory,root:prepared.root,checks:['wheel with conversation focused','wheel after splitter drag','wheel after switching panels','manual create','edit','reload persistence','goal','stale version refused','invalid date refused','no inference for CRUD','invalid file refused','download','responsive layout','delete',...(photo?['photo to vision to State to UI']:[])],nutrition,
    calls:machine.executions.flatMap(e=>e.calls.map(c=>({id:c.id,target:c.target?.definition.name,outcome:c.outcome}))) }
  writeFileSync(join(directory,'report.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify({directory,checks:report.checks,entries:nutrition.entries},null,2))
}catch(error){
  if(inspectedPage){
    console.error(await inspectedPage.locator('body').innerText())
    await inspectedPage.screenshot({path:join(directory,'failure.png'),fullPage:true})
  }
  console.error(directory)
  writeFileSync(join(directory,'failure-trace.json'),JSON.stringify(machine.executions.map(e=>({id:e.id,outcome:e.outcome,calls:e.calls}))))
  throw error
}finally{await browser.close();await host.close();await installed.close();await assets.close()}
