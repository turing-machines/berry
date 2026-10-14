import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {localClient} from '../fixtures/local-client.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {LocalExecutableSource} from '../../adapters/discovery/locations.ts'
import {HostComponents} from '../../composition/components.ts'
import {HarnessDiscovery} from '../../composition/harnesses.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {distribution} from '../../composition/distribution.ts'
import {ComponentManager} from '../../machine/components.ts'
import {MachinePermissions} from '../../machine/permissions.ts'
import {Agents} from '../../machine/agents.ts'
import {executionStatus} from '../../machine/control/execution.ts'
import {readHarnesses, readHarnessReview} from '../../server/harnesses.ts'
import {outputRecords} from '../../composition/recorded-output.ts'
import type {InputRequest} from '../../machine/ui/input.ts'
import type {InteractionRequest} from '../../machine/ui/interaction.ts'
import type {SurfaceReference} from '../../machine/ui/content.ts'
import type {Json} from '../../machine/memory/value.ts'

export default scenario({id:'harness-ui',version:'7',boundary:'api',modelMode:'live',resources:['native-harness'],
  timeoutMs:480000,evidenceBytes:67108864,
  description:'A normally discovered native harness reads the installed UI catalog, publishes a validated form and answers its exact instance action. Optional actual shared-browser interaction checks rendering and reload; the API variant checks machine restart.',
  async run(context){
    const {profile,executable,nativeHome}=context.input
    if(!['codex','claude'].includes(String(profile)) || typeof executable!=='string' || !isAbsolute(executable)
      || typeof nativeHome!=='string' || !isAbsolute(nativeHome))throw new Error('Select an observed executable and its authorized native home')
    const clock=new SystemClock(),declaration=join(context.workspace,'assembly.yaml')
    const capabilities=["machine.call.read","machine.call.send","machine.call.cancel","machine.user.request","machine.user.terminal",
      "machine.user.respond","machine.ui.unpublish","machine.ui.publish","machine.instance.send","machine.instance.read","machine.instance.state.read","machine.instance.state.write","machine.ui.call"]
    await writeFile(declaration,'packages: {berry/local-computer: {version: "3"}}\ncapabilities: '+JSON.stringify(capabilities)
      +'\nentry: null\npermissions: []\nlimits: {calls: 512, steps: 4096, concurrency: 4, timeout: 360000}\n')
    const bytes=await buildAssembly(declaration),configuration=assemblyConfiguration(bytes)
    const path=dirname(executable)+(process.platform==='win32' ? ';' : ':')+(process.env.PATH ?? '')
    let storage=new MemoryStore()
    const open=async()=>{
      const host=await new HostComponents({workspace:context.workspace,state:join(context.directory,'machine.sqlite'),
        environment:{PATH:path,...Object.fromEntries(['SystemRoot','TEMP','TMP','APPDATA','LOCALAPPDATA'].flatMap(name=>process.env[name] ? [[name,process.env[name]!]] : []))}},undefined,configuration, undefined, undefined, undefined, context.log).open()
      const {machine,assembly}=await openAssembly(storage,bytes,host,{},fetch,host.code, undefined, undefined, undefined, context.log)
      const discovery=new HarnessDiscovery(machine,new ComponentManager(machine.state!,distribution.types.map(type=>type.package)),
        new MachinePermissions(machine.state!),clock,context.workspace,{},async()=>({sources:[new LocalExecutableSource(context.workspace,{PATH:path},nativeHome)],unavailable:[]}))
      return {host,machine,assembly,discovery}
    }
    let owner=await open()
    const close=async()=>{await owner.discovery.close();await owner.host.close();await owner.machine.close()}
    const reopen=async()=>{await close();storage=new MemoryStore(await Array.fromAsync(storage.read()));owner=await open()}
    context.defer('machine',close)
    context.collect('history',async()=>{await context.evidence.save('history.bundle',await owner.machine.export(),'application/json')})
    const found=readHarnesses(await owner.discovery.send({action:'refresh'},context.signal))
    const candidate=found.candidates.find(item=>item.path===executable && item.title===(profile==='codex' ? 'Codex' : 'Claude Code'))
    assert.ok(candidate)
    const review=readHarnessReview(await owner.discovery.send({action:'review',candidate:candidate.id},context.signal))
    await context.evidence.json('review',review)
    const receipt=await owner.discovery.send({action:'add',candidate:candidate.id,review:review.review},context.signal) as {agent:string}
    await reopen()
    const agents=()=>new Agents(owner.machine,{limits:owner.assembly.limits},clock)
    const id=await agents().open(receipt.agent),marker='native-ui-'+randomBytes(10).toString('hex')
    const preparation=owner.machine.installations.find(item=>item.installation.exports.some(entry=>entry.target===owner.machine.inspect(id).target.id))!
    const entry=preparation.installation.exports.find(item=>item.target===owner.machine.inspect(id).target.id)!
    const binding=preparation.installation.connections?.['acp.session']
    assert.ok(binding)
    const client=context.input.client===true ? await localClient(context,owner.machine,{entry,executionId:id,limits:owner.assembly.limits},
      owner.host.channels(owner.machine),clock) : undefined
    const guidance=owner.machine.targets.find(item=>item.id==="machine.ui.publish")!.definition.description
    const catalogs=[...guidance.matchAll(/([a-z][\w.-]*): load\(\{from:"([^"]+)"\}\)/g)]
      .map(match=>({format:match[1]!,address:match[2]!}))
    assert.ok(catalogs.length)
    const catalogIndex=/Optional full format index: (sha256:[a-f0-9]{64})/.exec(guidance)?.[1]
    const reads=[...catalogs.map(catalog=>catalog.address),...(catalogIndex ? [catalogIndex] : [])]
    if(context.input.catalog)assert.ok(catalogs.some(catalog=>catalog.format===context.input.catalog))
    const ui=()=>owner.host.channels(owner.machine).find(channel=>channel.name==='ui')!
    const answered=new Set<string>()
    let completedPrompts=0
    const wait=async(expected:string,count:number)=>{
      const deadline=Date.now()+180000
      for(;;){
        context.signal.throwIfAborted()
        const machine=owner.machine,view=machine.inspect(id)
        assert.equal(view.outcome,null,'The original conversation ended; it will not be retried')
        for(const call of view.calls){
          if(!["machine.user.request"].includes(call.target?.id ?? '') || call.outcome?.status!=='completed' || answered.has(call.id))continue
          const request=await machine.value(call.args!) as unknown as InputRequest|InteractionRequest
          const detailed=!('question' in request)
          if(detailed)assert.ok(request.kind==='form' && request.details && request.fields.length===1 && request.fields[0]!.id==='permission')
          const question='question' in request ? request.question : request.details!
          assert.ok(question.includes('load') && reads.some(address=>question.includes(address))
            || question.includes("machine.ui.publish") && question.includes(marker),'Only the requested catalog read and publication may be approved')
          const options='question' in request ? request.options : request.kind==='form' && request.fields[0]!.type==='string'
            ? request.fields[0]!.choices!.map(choice=>({id:choice.value,label:choice.label})) : []
          const choices=options.filter(option=>option.label.startsWith('Allow once: '))
          assert.equal(choices.length,1);assert.ok(answered.size<6);answered.add(call.id)
          const action=await ui().send!({operation:'act',machineId:machine.id,generation:machine.generation,
            source:(await machine.outcome(call.outcome)).content,action:'answer',input:detailed ? {action:'accept',values:{permission:choices[0]!.id}}
              : {status:'answered',selected:[choices[0]!.id],text:''},requestId:'ui-permission-'+answered.size},context.signal) as {executionId:string}
          assert.equal((await machine.run(action.executionId)).status,'completed')
        }
        const records=await outputRecords(machine,id),responses=records.filter(record=>record.direction==='output'
          && (record.content as {type?:string})?.type==='response.completed')
        if(responses.length>=count && executionStatus(view)==='idle'){
          const native=view.calls.filter(call=>call.target?.id===binding)
          const inputs=await Promise.all(native.map(call=>machine.value(call.args!)))
          const prompts=native.filter((_,index)=>(inputs[index] as {operation?:string}).operation==='prompt')
          assert.equal(prompts.length,completedPrompts+1,'Only the original native prompt may complete')
          assert.equal(prompts.at(-1)!.outcome?.status,'completed','The native turn must finish before its UI action is tested')
          const text=responses.map(record=>(record.content as {response:{content:string}}).response.content).join('\n')
          if(expected)assert.ok(text.includes(expected),text.slice(-2000));completedPrompts=prompts.length;return
        }
        assert.ok(Date.now()<deadline,'The original native UI turn timed out; it will not be retried')
        await delay(100,undefined,{signal:context.signal})
      }
    }
    let running=owner.machine.run(id);void running.catch(()=>{})
    const natural=context.input.natural===true
    const prompt=(natural
      ? `Покажи прямо в этом чате интерактивную форму с названием ${marker}: поле «Note» и кнопку «Send note». По нажатию отправь введённую заметку в этот разговор. Отдельный сайт или файлы не нужны. Когда я отправлю заметку, ответь её текстом.`
      : `Show an interactive form here titled ${marker}. Use the installed Berry component catalog: a field labeled "Note" and a button labeled "Send note" that sends its entered text to this conversation. Read the advertised catalog with Berry load and display the form with Berry machine.ui.publish. Do not use native tools, files, network, delegation or print the document JSON in chat. Reply "Form ready: ${marker}" after displaying it. When I submit the form, reply with the submitted text without tools.`)
      +(context.input.catalog ? ` Use the advertised ${context.input.catalog} catalog and its exact document format.` : '')
    if(client){
      await client.page.getByRole('textbox',{name:'Message',exact:true}).fill(prompt)
      await client.page.getByRole('button',{name:'Send',exact:true}).click()
    }else await owner.machine.send(id,{id:'create-form',content:prompt})
    await wait(natural ? '' : 'Form ready: '+marker,1)
    const calls=(await owner.machine.details(id)).calls,publications=calls.filter(call=>call.target?.id==="machine.ui.publish" && call.outcome?.status==='completed')
    assert.equal(publications.length,1);assert.equal(publications[0]!.outcome?.status,'completed')
    assert.ok(calls.some(call=>call.target?.definition.name==='load' && call.outcome?.status==='completed'))
    const document=await owner.machine.value(publications[0]!.args!) as {format:string;document:Json;actions:{name:string;tool?:string;root?:string;entry?:string;access?:{input?:string}}[]}
    assert.ok(catalogs.some(catalog=>catalog.format===document.format),'The publication must use an installed catalog')
    const action=document.actions.find(action=>action.access?.input==='instance' && (document.format==='a2ui'
      ? action.root===preparation.root && action.entry==='a2ui_input' : action.tool==="machine.instance.send"))
    assert.ok(action,'The form must address its original instance')
    const source=publications[0]!.outcome!.content as SurfaceReference
    await context.evidence.json('publication',{call:publications[0]!.id,source,document:document as unknown as Json})
    const before=(await outputRecords(owner.machine,id)).filter(record=>record.direction==='output'
      && (record.content as {type?:string})?.type==='response.completed').length
    const submitted='submitted-'+randomBytes(12).toString('hex')
    if(client){
      const form=client.page.frameLocator('iframe[title='+JSON.stringify(marker)+']')
      await form.getByLabel('Note',{exact:true}).waitFor()
      await client.page.reload()
      await client.page.getByRole('button',{name:'Open interface: '+marker,exact:true}).click()
      await form.getByLabel('Note',{exact:true}).fill(submitted)
      await context.evidence.save('catalog-form.png',await client.page.screenshot({fullPage:true}),'image/png')
      await form.getByRole('button',{name:'Send note',exact:true}).click()
    }else{
      await reopen();await running.catch(()=>{})
      assert.equal(await agents().open(receipt.agent),id)
      const messages=document.document as {createSurface?:{surfaceId:string};updateComponents?:{components:{id:string;component:string;action?:{event:{name:string}}}[]}}[]
      const input=document.format==='a2ui' ? {message:{version:'v0.9.1',action:{name:action.name,
        surfaceId:messages.find(message=>message.createSurface)!.createSurface!.surfaceId,
        sourceComponentId:messages.flatMap(message=>message.updateComponents?.components ?? []).find(component=>component.action?.event.name===action.name)!.id,
        timestamp:new Date().toISOString(),context:{content:submitted}}},metadata:{}} : {content:submitted}
      const accepted=await ui().send!({operation:'act',machineId:owner.machine.id,generation:owner.machine.generation,
        source,action:action.name,input,requestId:'native-ui-submission'},context.signal) as {executionId:string}
      assert.ok(accepted.executionId);assert.equal((await owner.machine.run(accepted.executionId)).status,'completed')
    }
    running=owner.machine.run(id);void running.catch(()=>{})
    await wait(submitted,before+1)
    if(client){
      const response=(await outputRecords(owner.machine,id)).filter(record=>record.direction==='output'
        && (record.content as {type?:string})?.type==='response.completed').at(-1)!.content as {response:{id:string}}
      await client.page.locator('[data-message-id='+JSON.stringify(response.response.id)+']').getByText(submitted,{exact:false}).waitFor()
      assert.deepEqual(client.errors,[])
    }
    assert.equal(owner.machine.inspect(id).calls.filter(call=>call.target?.id==="machine.ui.publish" && call.outcome?.status==='completed').length,1)
    await context.evidence.json('result',{profile,natural,marker,submitted,instance:id,source,published:true,continued:true,answered:true,
      client:!!client,reloaded:!!client,machineRestart:!client})
  },
  graders:[{id:'native-ui',version:'2',required:true,async assess(evidence){
    const result=await evidence.json<{published:boolean;continued:boolean;answered:boolean;client:boolean;reloaded:boolean;machineRestart:boolean}>('result')
    const errors=result.client ? await evidence.json<string[]>('page-errors') : []
    return {status:result.published && result.continued && result.answered && errors.length===0
      && (result.client ? result.reloaded && !result.machineRestart : result.machineRestart && !result.reloaded) ? 'pass' : 'fail',
      explanation:result.client
        ? 'The normal discovered agent publishes an installed catalog form in the actual shared browser; after page reload its button sends the entered value to the same native session. This does not qualify packaged Windows.'
        : 'The normal discovered agent reads the installed catalog and publishes through Control; its retained action reaches the same native session after restart. This API witness does not establish client rendering.',
      evidence:['review','publication','result','history.bundle',...(result.client ? ['catalog-form.png','client.png','page-errors'] : [])]}
  }}],
})
