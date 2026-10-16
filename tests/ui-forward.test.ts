import {test} from 'node:test'
import assert from 'node:assert/strict'
import {presentationFixture} from './fixtures/presentation.ts'
import {buildComposition} from '../native/build.ts'
import {parseSource} from '../native/parse.ts'

const limits=()=>({calls:16,steps:48,concurrency:2,deadline:Date.now()+30000})
const source=(name:string,body:string,tools:string[],forward=tools)=>({path:name+'.md',content:`---
name: ${name}
description: Explicit presentation connection.
language: javascript
input: {}
output: {}
tools: ${JSON.stringify(tools.map(name=>forward.includes(name)?{[name]:{output:true}}:name))}
port: {input: false, output: true, limits: {messages: 32, bytes: 65536, pending: 1}}
---
${body}`})

test('a directly offered publishing Tool uses the caller output without schema loading', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const grants = ['machine.ui.publish', 'machine.state.read', 'machine.state.write']
  const definition = source('direct', `export default (input, tools, context) => {
    const selected = context.catalog().find(tool => tool.binding === 'machine.ui.publish');
    return tools[selected.name](input);
  }`, [], [])
  definition.content = definition.content.replace('language: javascript', 'language: javascript\ncatalog: true')
  const root = await f.machine.prepare(buildComposition([definition], 'direct', [], grants), grants)
  const id = await f.machine.invoke(root, 'direct', f.configuration, limits())
  assert.equal((await f.machine.run(id)).status, 'completed')
  assert.equal(f.machine.inspect(id).calls.length, 1)
  assert.equal((await f.machine.read(id)).records.filter(row => row.direction === 'output').length, 1)
})

test('one UI Tool call forwards through nested routines without a publication Tool or handler execution',async t=>{
  const f=await presentationFixture();t.after(f.close)
  assert.equal(f.machine.targets.some(target=>target.id==='publish_ui'),false)
  const tools=["machine.ui.publish","machine.state.read","machine.state.write"]
  const sources=[source('root','export default (x,t)=>t.child(x)',['child']),
    source('child',"export default (input,tools)=>tools[\"machine.ui.publish\"](input)",tools,["machine.ui.publish"])]
  const root=await f.machine.prepare(buildComposition(sources,'root',[],tools),tools)
  const id=await f.machine.invoke(root,'root',f.configuration,limits())
  const outcome=await f.machine.run(id)
  assert.equal(outcome.status,'completed',JSON.stringify(outcome))
  const output=(await f.machine.read(id)).records.filter(r=>r.direction==='output')
  assert.deepEqual(output.map(item=>item.content),[{presentation:[{...outcome.content as object,format:'html'}]}])
  assert.equal(f.machine.executions.length,2,'Only parent and child ran')
  const other=await f.machine.prepare(buildComposition([source('other',"export default (input,t)=>t[\"machine.ui.publish\"](input)",tools,["machine.ui.publish"])],'other',[],tools),tools)
  const denied=await f.machine.invoke(other,'other',{...f.configuration,previous:outcome.content},limits())
  assert.equal((await f.machine.run(denied)).status,'failed')
  assert.equal((await f.machine.read(denied)).records.filter(r=>r.direction==='output').length,0)
})

test('a Tool continuation retains its call-site grants and records publication in the same invocation',async t=>{
  const f=await presentationFixture();t.after(f.close)
  const tools=["machine.ui.publish","machine.state.read","machine.state.write"]
  const entry=source('entry','export default input=>input',["machine.state.read","machine.state.write"],[])
  entry.content=entry.content.replace('port:', "next: {to: machine.ui.publish, output: true}\nport:")
  const root=await f.machine.prepare(buildComposition([entry],'entry',[],tools),tools)
  const id=await f.machine.invoke(root,'entry',f.configuration,limits())
  const outcome=await f.machine.run(id)
  assert.equal(outcome.status,'completed',JSON.stringify(outcome))
  const output=(await f.machine.read(id)).records.filter(r=>r.direction==='output')
  assert.deepEqual(output.map(item=>item.content),[{presentation:[{...outcome.content as object,format:'html'}]}])
  assert.equal(f.machine.executions.length,1,'Lowering a Tool continuation does not create a child execution')
  const accepted=await f.ui.surfaces.accept(outcome.content as any,'save','saved through continuation','save-continuation')
  assert.equal((await f.machine.run(accepted.executionId!)).status,'completed')
  assert.deepEqual((await f.machine.state!.get('user','ui-notes')).value,['saved through continuation'])
})

test('forward is explicit; an unconnected UI document cannot publish before output admission',async t=>{
  const f=await presentationFixture();t.after(f.close)
  const invalid=source('invalid','export default ()=>null',["machine.state.read"])
  await assert.rejects(f.machine.prepare(buildComposition([invalid],'invalid',[],["machine.state.read"]),["machine.state.read"]),/no output port/)
  assert.throws(()=>parseSource(invalid.content.replace("tools: [{\"machine.state.read\":{\"output\":true}}]", "forward: [machine.state.read]")),/forward/)
  assert.throws(()=>parseSource(invalid.content.replace('output: true','output: false')),/port/)
  const root=await f.machine.prepare(buildComposition([source('silent',"export default (input,t)=>t[\"machine.ui.publish\"](input)",["machine.ui.publish"],[])],'silent',[],["machine.ui.publish"]),["machine.ui.publish"])
  const id=await f.machine.invoke(root,'silent',{format:'html',document:'<p>Hidden</p>',title:'Hidden',fallback:'Hidden'},limits())
  assert.equal((await f.machine.run(id)).status,'failed')
  assert.equal((await f.machine.read(id)).records.filter(r=>r.direction==='output').length,0)
  assert.equal((await f.ui.surfaces.list()).length,0)
})

test('the removed reference-only API is refused and stale document revisions cannot emit again',async t=>{
  const f=await presentationFixture();t.after(f.close)
  const tools=["machine.ui.publish","machine.state.read","machine.state.write"]
  const root=await f.machine.prepare(buildComposition([source('reject',`export default async (input,t)=>{
    if(!input.stale)return t["machine.ui.publish"]({presentation:[{text:'Removed API'}]});
    const first=await t["machine.ui.publish"](input.configuration);
    await t["machine.ui.publish"]({...input.configuration,previous:first});
    return t["machine.ui.publish"]({...input.configuration,previous:first});
  }`,tools,["machine.ui.publish"])],'reject',[],tools),tools)
  for(const stale of [false,true]) {
    const id=await f.machine.invoke(root,'reject',{configuration:f.configuration,stale},limits())
    const outcome=await f.machine.run(id)
    assert.equal(outcome.status,'failed',JSON.stringify(outcome))
    assert.equal((await f.machine.read(id)).records.filter(r=>r.direction==='output').length,stale?2:0)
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
        // A presented item names its format; the machine knows the surface by its reference.
        if(value?.presentation) reference={surface:value.presentation[0].surface,revision:value.presentation[0].revision}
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
