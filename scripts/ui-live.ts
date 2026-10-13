import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {modelDefaults} from '../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {chromium} from 'playwright-core'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly,openAssembly,startAssembly} from '../composition/assembly.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {address,type Json} from '../machine/memory/value.ts'

const generationModel = new OpenRouterComponent().describe().models.find(model => model.connection === modelDefaults.generation.request)!.id

// The shipped assistant authors the component. The evaluator only uses it.
if(!process.env.OPENROUTER_API_KEY)throw new Error('OPENROUTER_API_KEY is required')
const directory=mkdtempSync(join(tmpdir(),'berry-ui-live-'))
console.log(directory)
const workspace=join(directory,'workspace'),state=join(directory,'machine.sqlite')
mkdirSync(workspace)
const installed=await new HostComponents({workspace,state,environment:{PATH:process.env.PATH??'',LANG:'C.UTF-8'}}).open()
const requests:{model:string;status:number}[]=[]
let dispatched=0
const opened=await openAssembly(state,await buildAssembly('assemblies/assistant/machine.yaml'),installed,
  {openrouter:process.env.OPENROUTER_API_KEY},async(url,init)=>{
    if(++dispatched>16)throw new Error('UI evaluation inference budget exhausted')
    const body=JSON.parse(String(init?.body))
    assert.ok([generationModel,'typesafe/jev-1.13'].includes(body.model),'Use the configured generation or classification model')
    const response=await fetch(url,init)
    requests.push({model:body.model,status:response.status})
    return response
  },installed.code,undefined,installed.files)
const {machine}=opened,baseline=machine.installations.length
const assembly={...opened.assembly,limits:{calls:64,steps:256,concurrency:2,timeout:360000}}
const id=(await startAssembly(machine,assembly,Date.now()))!
const {serveAssets}=await import(new URL('../clients/desktop/assets.mjs',import.meta.url).href)
const assets=await serveAssets(resolve('clients/app/dist'),0),token=randomBytes(32).toString('hex')
const host=new Host(machine,{token,entry:assembly.entry, entrySelection: assembly.entrySelection, startup: assembly.startup,executionId:id,
  clientOrigin:assets.url,limits:assembly.limits},new SystemClock(),installed.channels(machine))
const browser=await chromium.launch({headless:true,channel:'chromium'})
const page=await browser.newPage({viewport:{width:1100,height:1000}}),errors:string[]=[]
page.on('pageerror',error=>errors.push(error.message))
page.setDefaultTimeout(30000)
const scenario=process.argv[2]??'notes'
if(!['notes','examples','choices','catalog'].includes(scenario))throw new Error('Expected notes, examples, choices or catalog')
const goal=scenario==='choices'?'Спроси меня, какой ответ я хочу: короткий или подробный. Покажи варианты кнопками прямо в чате, чтобы я мог выбрать. После выбора ответь одной фразой, какой вариант я выбрал.':scenario==='examples'?'покажи примеры с gen ui тут':'Покажи прямо здесь красивый интерактивный список заметок. Поле назови «Заметка», кнопку добавления — «Добавить». Заметки должны сохраняться: закрыв и снова открыв компонент, я должен увидеть их. Сделай рабочий пример сразу.'
const selectedGoal=scenario==='catalog'?'Show a compact shopping planner here: an Edit tab with a Note field and Save note button, and a Records tab with a table listing Apples (3) and Milk (1). Save my note in the machine so it remains available later. Use ready-made controls.':goal
writeFileSync(join(directory,'goal.txt'),selectedGoal)
let error=''
try{
  const url=await host.listen()
  await page.goto(assets.url)
  await page.getByRole('textbox',{name:'Machine address',exact:true}).fill(url)
  await page.getByRole('textbox',{name:'Access token',exact:true}).fill(token)
  await page.getByRole('button',{name:'Connect',exact:true}).click()
  if(scenario==='examples'){
    await page.getByPlaceholder('Message').fill('привет')
    await page.getByRole('button',{name:'Send',exact:true}).click()
    for await(const event of machine.subscribe(id,{signal:AbortSignal.timeout(60000),limit:128})){
      assert.equal(event.outcome,null)
      if(machine.inspect(id).calls.length&&machine.inspect(id).status==='idle')break
    }
  }
  await page.getByPlaceholder('Message').fill(selectedGoal)
  await page.getByRole('button',{name:'Send',exact:true}).click()
  if(scenario==='choices'){
    await page.getByRole('button',{name:'Send answer',exact:true}).waitFor({timeout:180000})
    assert.equal(await page.locator('iframe').count(),0)
    await page.getByRole('button',{name:/подробн/i}).click()
    await page.getByRole('button',{name:'Send answer',exact:true}).click()
    await page.getByText('Answer delivered',{exact:true}).waitFor()
    for await(const event of machine.subscribe(id,{signal:AbortSignal.timeout(120000),limit:128})){
      assert.equal(event.outcome,null)
      const records=(await machine.read(id)).records
      const answer=records.find(item=>item.direction==='input' && typeof item.content==='object' && item.content!==null && 'inputResponse' in item.content)
      if(answer && records.some(item=>item.sequence>answer.sequence && typeof item.content==='object' && item.content!==null && 'type' in item.content && item.content.type==='response.completed') && machine.inspect(id).status==='idle')break
    }
    await page.screenshot({path:join(directory,'choices.png'),fullPage:true})
  }else{
  await page.locator('iframe:not([title="Interface preview"])').first().waitFor({timeout:300000})
  if(scenario==='catalog'){
    const form=page.frameLocator('iframe:not([title="Interface preview"])').first()
    await form.getByRole('tab',{name:'Records',exact:true}).click()
    await form.getByRole('table').getByText('Apples',{exact:true}).waitFor()
    await form.getByRole('tab',{name:'Edit',exact:true}).click()
    await form.getByLabel('Note',{exact:true}).fill('A note saved through installed components')
    await form.getByRole('button',{name:'Save note',exact:true}).click()
    await form.getByRole('status').filter({hasText:'completed'}).waitFor()
    const frame=page.frames().find(frame=>frame!==page.mainFrame())!
    assert.equal(await frame.locator('#ui-spec').count(),1,'Use the installed catalog renderer')
    await page.screenshot({path:join(directory,'catalog.png'),fullPage:true})
  }else if(scenario==='notes'){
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
  }else{
    const frame=page.frames().find(frame=>frame!==page.mainFrame())!
    await frame.locator('button,input,select').first().waitFor()
    // Only operate authored controls; never fill in missing application code.
    const field=frame.locator('input[type=text],input:not([type]),textarea').first()
    if(await field.count())await field.fill('Проверка примера')
    const buttons=frame.getByRole('button'),count=Math.min(await buttons.count(),5)
    let changed=false
    for(let i=0;i<count&&!changed;i++){
      const button=buttons.nth(i)
      if(!await button.isVisible()||!await button.isEnabled())continue
      const before=await frame.locator('body').innerText()
      await button.click()
      changed=await frame.waitForFunction(previous=>document.body.innerText!==previous,before,{timeout:3000}).then(()=>true,()=>false)
    }
    assert.ok(changed,'An authored example must react visibly to interaction')
    await page.screenshot({path:join(directory,'examples.png'),fullPage:true})
  }
  }
  // Wait for the bounded model turn to settle, not for a fixed delay.
  for await(const event of machine.subscribe(id,{signal:AbortSignal.timeout(60000),limit:128})){
    assert.equal(event.outcome,null,JSON.stringify(event.outcome))
    if(machine.inspect(id).status==='idle')break
  }
  const calls=(await machine.details(id)).calls
  const loaded=calls.findIndex(call=>call.target?.definition.name==='load'&&call.outcome?.status==='completed')
  if(scenario!=='choices') assert.ok(loaded>=0,'The assistant must load the shared UI instructions')
  if(scenario==='choices')assert.ok(calls.some(call=>call.target?.definition.name==="machine.user.request"&&call.outcome?.status==='completed'))
  else {
    const ui=installed.channels(machine).find(resource=>resource.name==='ui')!
    const retained=await ui.read(new AbortController().signal) as {items:unknown[]}
    assert.ok(retained.items.length,'A document must be admitted by the UI owner')
  }
  assert.equal(calls.some(call=>["machine.package.build","machine.package.prepare","machine.package.select","machine.package.start"].includes(call.target?.definition.name??'')),false)
  if(scenario==='examples'||scenario==='choices'||scenario==='catalog')assert.equal(calls.some(call=>["computer.write_text","computer.retain_directory","machine.service.start","machine.service.serve"].includes(call.target?.definition.name??'')),false,'Inline examples require no workspace/import/service detour')
  if(scenario==='choices')assert.equal(calls.some(call=>call.target?.definition.name==="machine.ui.publish"),false,'Answer choices display directly without another UI call')
  if(scenario==='catalog')assert.equal(calls.some(call=>call.target?.definition.name==='publish_ui'),false,'Catalog documents display in one call')
  if(scenario==='catalog'){
    const writes=machine.executions.flatMap(execution=>machine.inspect(execution.id).calls)
      .filter(call=>["machine.instance.state.write","machine.state.write"].includes(call.target?.definition.name??'') && call.outcome?.status==='completed')
    const saved=writes.at(-1)
    assert.ok(saved,'The submitted note must have a durable machine write')
    const input=await machine.value(saved.args!) as {key:string;value:Json}
    assert.ok(JSON.stringify(input.value).includes('A note saved through installed components'))
    const ui=await installed.channels(machine).find(resource=>resource.name==='ui')!.read(new AbortController().signal) as {items:{instanceId?:string}[]}
    const instance=ui.items.find(item=>item.instanceId)?.instanceId
    const namespace=saved.target?.definition.name==="machine.instance.state.write"?'instance:'+address(instance!).slice(7):'user'
    assert.equal(address((await machine.state!.get(namespace,input.key)).value),address(input.value),'Verify durable data independently of the UI status label')
  }
  assert.equal(machine.installations.length,baseline,'UI adds no agent composition')
  assert.deepEqual(errors,[])
}catch(cause){error=cause instanceof Error?cause.message:String(cause);process.exitCode=1}
finally{
  // Keep public tool outcomes; never print model inference content or credentials.
  const calls=(await machine.details(id)).calls.map(call=>({name:call.target?.definition.name,status:call.outcome?.status,
    ...(call.outcome?.status==='failed'?{failure:call.outcome.content}:{})}))
  const report={status:error?'failed':'passed',scenario,error,requests,calls,errors,baseline,installations:machine.installations.length}
  writeFileSync(join(directory,'report.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report))
  await page.screenshot({path:join(directory,'final.png'),fullPage:true}).catch(()=>{})
  await browser.close();await host.close();await assets.close();await installed.close()
}
