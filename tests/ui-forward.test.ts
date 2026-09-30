import {test} from 'node:test'
import assert from 'node:assert/strict'
import {presentationFixture} from './fixtures/presentation.ts'
import {buildComposition} from '../routines/build.ts'
import {parseSource} from '../routines/parse.ts'

const limits=()=>({calls:16,steps:48,concurrency:2,deadline:Date.now()+30000})
const source=(name:string,body:string,tools:string[],forward=tools)=>({path:name+'.md',content:`---
name: ${name}
description: Explicit presentation connection.
language: javascript
input: {}
output: {}
tools: ${JSON.stringify(tools)}
forward: ${JSON.stringify(forward)}
port: {input: false, output: true, limits: {messages: 32, bytes: 65536, pending: 1}}
---
${body}`})

test('publication, explicit presentation and nested port forwarding retain exact references without mounting or executing handlers',async t=>{
  const f=await presentationFixture();t.after(f.close)
  const sources=[source('root','export default (x,t)=>t.child(x)',['child']),
    source('child',`export default async (input,tools)=>{
      const ref=await tools.publish_ui(input);
      await tools.present_ui({presentation:[{text:'Before'},ref,{text:'After'}]});
      return ref;
    }`,['publish_ui','present_ui','get_state','set_state'],['present_ui'])]
  // The fixture's loader grants must describe this new external dependency too.
  const root=await f.machine.install(buildComposition(sources,'root',[],['publish_ui','present_ui','get_state','set_state']),['publish_ui','present_ui','get_state','set_state'])
  const id=await f.machine.startInstalled(root,'root',f.configuration,limits())
  const outcome=await f.machine.run(id)
  assert.equal(outcome.status,'completed',JSON.stringify(outcome))
  const output=(await f.machine.read(id)).records.filter(r=>r.direction==='output')
  assert.equal(output.length,1)
  assert.deepEqual(output[0]!.content,{presentation:[{text:'Before'},outcome.content,{text:'After'}]})
  assert.equal(f.machine.executions.length,2,'Only the parent and child ran; no UI handlers or synthetic presentation execution')
  const before=f.machine.revision
  await f.ui.resource.send!({operation:'resolve',source:outcome.content},new AbortController().signal)
  assert.equal(f.machine.revision,before)
  const stranger=await f.machine.install(buildComposition([source('other','export default (ref,t)=>t.present_ui({presentation:[ref]})',['present_ui'])],'other',[],['present_ui']),['present_ui'])
  const denied=await f.machine.startInstalled(stranger,'other',outcome.content,limits())
  assert.equal((await f.machine.run(denied)).status,'failed')
  assert.equal((await f.machine.read(denied)).records.filter(r=>r.direction==='output').length,0)
})

test('forward is checked as an explicit port connection; showing an unconnected result publishes nothing',async t=>{
  const f=await presentationFixture();t.after(f.close)
  const invalid=source('invalid','export default ()=>null',['get_state'])
  await assert.rejects(f.machine.install(buildComposition([invalid],'invalid',[],['get_state']),['get_state']),/no output port/)
  assert.throws(()=>parseSource(invalid.content.replace('forward: ["get_state"]','forward: ["ungranted"]')),/forward/)
  assert.throws(()=>parseSource(invalid.content.replace('output: true','output: false')),/port|forward/)
  const root=await f.machine.install(buildComposition([source('silent','export default (_,t)=>t.present_ui({presentation:[{text:"hidden"}]})',['present_ui'],[])],'silent',[],['present_ui']),['present_ui'])
  const id=await f.machine.startInstalled(root,'silent',null,limits())
  assert.equal((await f.machine.run(id)).status,'failed')
  assert.equal((await f.machine.read(id)).records.filter(r=>r.direction==='output').length,0)
})

test('malformed and stale presentations are known refusals and never emit a partial list',async t=>{
  const f=await presentationFixture();t.after(f.close)
  const tools=['publish_ui','present_ui','get_state','set_state']
  const root=await f.machine.install(buildComposition([source('reject',`export default async (input,t)=>{
    const first=await t.publish_ui(input.configuration);
    if(input.stale) await t.publish_ui({...input.configuration,previous:first});
    return t.present_ui({presentation:[{text:'Must not appear'},first,...(input.stale ? [] : [{surface:'invalid',revision:1}])]});
  }`,tools,['present_ui'])],'reject',[],tools),tools)
  for(const stale of [false,true]) {
    const id=await f.machine.startInstalled(root,'reject',{configuration:f.configuration,stale},limits())
    const outcome=await f.machine.run(id)
    assert.equal(outcome.status,'failed',JSON.stringify(outcome))
    assert.match(JSON.stringify(outcome.content),stale ? /current publication/ : /Invalid surface/)
    assert.equal((await f.machine.read(id)).records.filter(r=>r.direction==='output').length,0)
  }
})

test('a native model caller forwards a nested code publication next to ordinary text without structured model output',async t=>{
  const {inlineUIFixture}=await import('./fixtures/inline-ui.ts')
  const f=await inlineUIFixture();t.after(f.close)
  await f.machine.send(f.executionId,{id:'request',content:'Show a note form'})
  const running=f.machine.run(f.executionId)
  try {
    let reference:any
    for await(const page of f.machine.subscribe(f.executionId,{signal:AbortSignal.timeout(10000)})) {
      for(const record of page.records) {
        const value=record.content as any
        if(value?.presentation) reference=value.presentation[1]
        if(typeof value?.response?.content==='string' && value.response.content.startsWith('The form is ready')) {
          assert.ok(reference)
          const before=f.requests
          const accepted=await f.ui.surfaces.accept(reference,'save',{key:'inline-notes',version:0,value:['retained from conversation']},'save-once')
          assert.equal((await f.machine.run(accepted.executionId!)).status,'completed')
          assert.deepEqual((await f.machine.state!.get('user','inline-notes')).value,['retained from conversation'])
          assert.equal(f.requests,before,'Rendering and ordinary actions require no additional inference')
          return
        }
      }
      if(page.outcome) assert.fail(JSON.stringify(page.outcome))
    }
    assert.fail('No presentation was delivered')
  }finally{await f.machine.cancel(f.executionId);await running}
})
