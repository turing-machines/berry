import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {chromium} from 'playwright-core'
import {components} from '../composition/components.ts'
import {buildAssembly,openAssembly,startAssembly} from '../composition/assembly.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'

// The shipped assistant authors the component. The evaluator only uses it.
if(!process.env.OPENROUTER_API_KEY)throw new Error('OPENROUTER_API_KEY is required')
const directory=mkdtempSync(join(tmpdir(),'berry-ui-live-'))
console.log(directory)
const workspace=join(directory,'workspace'),state=join(directory,'machine.sqlite')
mkdirSync(workspace)
const installed=await components({workspace,state,environment:{PATH:process.env.PATH??'',LANG:'C.UTF-8'}})
const requests:{model:string;status:number}[]=[]
let dispatched=0
const opened=await openAssembly(state,buildAssembly('assemblies/assistant.yaml'),installed.bind,
  {openrouter:process.env.OPENROUTER_API_KEY},async(url,init)=>{
    if(++dispatched>16)throw new Error('UI evaluation inference budget exhausted')
    const body=JSON.parse(String(init?.body))
    assert.equal(body.model,'deepseek/deepseek-v4.1-flash')
    const response=await fetch(url,init)
    requests.push({model:body.model,status:response.status})
    return response
  },installed.code,installed.environment,installed.files)
const {machine}=opened,baseline=machine.installations.length
const assembly={...opened.assembly,limits:{calls:64,steps:256,concurrency:2,timeout:360000}}
const id=(await startAssembly(machine,assembly,Date.now()))!
const {serveAssets}=await import(new URL('../clients/desktop/assets.mjs',import.meta.url).href)
const assets=await serveAssets(resolve('clients/app/dist'),0),token=randomBytes(32).toString('hex')
const host=new Host(machine,{token,entry:assembly.entry,exports:assembly.exports,executionId:id,
  clientOrigin:assets.url,limits:assembly.limits},new SystemClock(),installed.resources)
const browser=await chromium.launch({headless:true,channel:'chromium'})
const page=await browser.newPage({viewport:{width:1100,height:1000}}),errors:string[]=[]
page.on('pageerror',error=>errors.push(error.message))
page.setDefaultTimeout(30000)
const goal='Покажи прямо здесь красивый интерактивный список заметок. Поле назови «Заметка», кнопку добавления — «Добавить». Заметки должны сохраняться: закрыв и снова открыв компонент, я должен увидеть их. Сделай рабочий пример сразу.'
writeFileSync(join(directory,'goal.txt'),goal)
let error=''
try{
  const url=await host.listen()
  await page.goto(assets.url)
  await page.getByRole('textbox',{name:'Machine address',exact:true}).fill(url)
  await page.getByRole('textbox',{name:'Access token',exact:true}).fill(token)
  await page.getByRole('button',{name:'Connect',exact:true}).click()
  await page.getByPlaceholder('Message').fill(goal)
  await page.getByRole('button',{name:'Send',exact:true}).click()
  await page.locator('iframe').first().waitFor({timeout:300000})
  const frame=page.frameLocator('iframe').first(),note='Сохранено через машинную подсистему UI'
  await frame.getByRole('textbox',{name:'Заметка',exact:true}).fill(note)
  await frame.getByRole('button',{name:'Добавить',exact:true}).click()
  await frame.getByText(note).waitFor()
  const content=page.frames().find(frame=>frame!==page.mainFrame())!
  await content.waitForFunction(async()=>!(await (window as unknown as {berryUI:{pending():Promise<unknown[]>}}).berryUI.pending()).length)
  await page.screenshot({path:join(directory,'inline.png'),fullPage:true})
  await page.getByRole('button',{name:'Close interface',exact:true}).click()
  await page.reload()
  await page.getByPlaceholder('Message').waitFor()
  assert.equal(await page.locator('iframe').count(),0,'Historical UI stays inert')
  await page.getByRole('button',{name:/^Open interface:/}).first().click()
  await frame.getByText(note).waitFor()
  await page.screenshot({path:join(directory,'reopened.png'),fullPage:true})
  // Wait for the bounded model turn to settle, not for a fixed delay.
  for await(const event of machine.subscribe(id,{signal:AbortSignal.timeout(60000),limit:128})){
    assert.equal(event.outcome,null,JSON.stringify(event.outcome))
    if(machine.inspect(id).status==='idle')break
  }
  const calls=machine.inspect(id).calls
  const loaded=calls.findIndex(call=>call.target?.definition.name==='load'&&call.outcome?.status==='completed')
  assert.ok(loaded>=0,'The assistant must load the shared UI instructions')
  assert.ok(loaded<calls.findIndex(call=>call.target?.definition.name==='publish_ui'),'Read the shared guide before authoring UI')
  for(const name of ['publish_ui','present_ui'])assert.ok(calls.some(call=>call.target?.definition.name===name&&call.outcome?.status==='completed'),name)
  assert.equal(calls.some(call=>['build_agent','prepare_agent','install_agent','start_agent'].includes(call.target?.definition.name??'')),false)
  assert.equal(machine.installations.length,baseline,'UI adds no agent composition')
  assert.deepEqual(errors,[])
}catch(cause){error=cause instanceof Error?cause.message:String(cause);process.exitCode=1}
finally{
  // Keep public tool outcomes; never print model inference content or credentials.
  const calls=machine.inspect(id).calls.map(call=>({name:call.target?.definition.name,status:call.outcome?.status,
    ...(call.outcome?.status==='failed'?{failure:call.outcome.content}:{})}))
  const report={status:error?'failed':'passed',error,requests,calls,errors,baseline,installations:machine.installations.length}
  writeFileSync(join(directory,'report.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report))
  await page.screenshot({path:join(directory,'final.png'),fullPage:true}).catch(()=>{})
  await browser.close();await host.close();await assets.close();await installed.close()
}
