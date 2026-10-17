import {test} from 'node:test'
import assert from 'node:assert/strict'
import {uiResponseFixture,inlineText,inlineChunks} from './fixtures/ui-response.ts'
import {readInlineSpec} from '../adapters/json-render/stream.ts'
import type {Json} from '../machine/memory/value.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'
import {UIHost} from '../composition/ui-host.ts'
import {jsonRenderer} from '../composition/ui-renderers.ts'
import {fencedCode} from '../utils/markdown.ts'

const signal=()=>new AbortController().signal
async function output(f:Awaited<ReturnType<typeof uiResponseFixture>>,id:string,completed=true){
  const records=(await f.machine.read(id)).records
  const record=(completed?records.find(item=>typeof item.content==='object' && item.content!==null && 'type' in item.content && item.content.type==='response.completed'):undefined) ?? records.find(item=>typeof item.content==='string')
  assert.ok(record)
  return {operation:'response',format:'json-render',executionId:id,recordId:record.id}
}

test('model-authored reference chips use ordinary recorded Gen UI output and carry no invocation authority', async t => {
  const spec = {root: 'chip', state: {}, elements: {chip: {type: 'ReferenceChip', props: {
    title: 'A user-installed agent', detail: 'Continue reading the existing task', reference: {kind: 'instance', id: 'machine/execution/42'},
  }}}}
  const text = 'Task accepted.\n```spec\n' + Object.entries(spec).map(([key, value]) => JSON.stringify({op: 'add', path: '/' + key, value})).join('\n') + '\n```'
  const f = await uiResponseFixture({text}); t.after(f.close)
  const id = await f.start(); assert.equal((await f.machine.run(id)).status, 'completed')
  const request = await output(f, id), shown = await f.ui.resource.send(request, signal()) as {source: SurfaceReference; before: string}
  assert.equal(shown.before, 'Task accepted.')
  assert.deepEqual((await f.ui.surfaces.resolve(shown.source)).actions, [])
  assert.deepEqual(f.machine.inspect(id).calls.map(call => call.target?.id), ['model'])
  assert.deepEqual(await f.ui.resource.send(request, signal()), shown)
  assert.equal((await f.ui.surfaces.list()).length, 1)
  assert.match(await (await fetch(await f.ui.mount(shown.source, 'reference-test'))).text(), /ReferenceChip/)
})

test('native inline UI uses exact recorded output; two agents share the renderer and actions replay once',async t=>{
  const f=await uiResponseFixture();t.after(f.close)
  const id=await f.start();assert.equal((await f.machine.run(id)).status,'completed')
  const request=await output(f,id)
  const shown=await f.ui.resource.send(request,signal()) as {source:SurfaceReference}
  assert.deepEqual(await f.ui.resource.send(request,signal()),shown)
  assert.deepEqual(f.machine.inspect(id).calls.map(call=>call.target?.id),['model'])
  const source=shown.source
  const args={key:'inline-record',version:0,value:{note:'Retained'}}
  const action=await f.ui.surfaces.accept(source,"machine.state.write",args,'one')
  assert.equal((await f.machine.run(action.executionId!)).status,'completed')
  assert.equal((await f.ui.surfaces.accept(source,"machine.state.write",args,'one')).executionId,action.executionId)
  await assert.rejects(f.ui.surfaces.accept(source,"machine.state.write",args,'two'),/allowance|exhausted/)
  await f.ui.resource.send(request,signal())
  await assert.rejects(f.ui.surfaces.accept(source,"machine.state.write",args,'three'),/allowance|exhausted/)
  assert.deepEqual((await f.machine.state!.get('user','inline-record')).value,{note:'Retained'})
  const other=await f.start('second');await f.machine.run(other)
  const next=await f.ui.resource.send(await output(f,other),signal()) as {source:SurfaceReference}
  assert.notEqual(next.source.surface,source.surface)
  assert.equal((await f.ui.surfaces.list()).length,2)
  await assert.rejects(f.ui.resource.send({...request,text:inlineText} as Json,signal()),/Unknown UI operation/)
  await assert.rejects(f.ui.resource.send({...request,recordId:'forged'},signal()),/Unknown recorded/)
})

test('a Tool-capable request retains its provisional UI and publishes only its completed answer',async t=>{
  const f=await uiResponseFixture({paused:true});t.after(f.close)
  const id=await f.start(),running=f.machine.run(id);await f.ready
  assert.equal((await f.machine.read(id)).records.filter(record=>record.direction==='output').length,0)
  assert.equal((await f.ui.surfaces.list()).length,0)
  f.resume();assert.equal((await running).status,'completed')
  const shown=await f.ui.resource.send(await output(f,id),signal()) as {source:SurfaceReference}
  assert.ok(shown.source)
  assert.equal((await f.ui.surfaces.list()).length,1)
})

test('a complete-looking stream stays inert until durable completion and cancellation admits nothing',async t=>{
  const f=await uiResponseFixture({paused:true,answerOnly:true});t.after(f.close)
  const id=await f.start(),running=f.machine.run(id)
  await f.ready
  // Wait for ordinary port forwarding; no synthetic completion is inserted.
  for await(const page of f.machine.subscribe(id,{signal:AbortSignal.timeout(5000)}))if(page.records.some(item=>typeof item.content==='string'))break
  const preview=await f.ui.resource.send(await output(f,id,false),signal()) as {complete:boolean;spec?:Json}
  assert.equal(preview.complete,false);assert.ok(preview.spec)
  assert.equal((await f.ui.surfaces.list()).length,0)
  await f.machine.cancel(id);await running
  await f.ui.resource.send(await output(f,id,false),signal())
  assert.equal((await f.ui.surfaces.list()).length,0)
})

test('successive streamed snapshots share one generation and publish once only after its durable completion',async t=>{
  const f=await uiResponseFixture({chunks:inlineChunks,paused:true,answerOnly:true});t.after(f.close)
  const id=await f.start(),running=f.machine.run(id)
  await f.ready
  for await(const page of f.machine.subscribe(id,{signal:AbortSignal.timeout(5000)}))if(page.records.some(item=>typeof item.content==='string'))break
  const request=await output(f,id,false)
  const first=await f.ui.resource.send(request,signal()) as {complete:boolean;spec:typeof import('./fixtures/ui-response.ts').spec}
  assert.equal(first.complete,false);assert.deepEqual(first.spec.elements.root.children,[])
  f.advance()
  for await(const page of f.machine.subscribe(id,{signal:AbortSignal.timeout(5000)}))if(page.records.some(item=>typeof item.content==='string' && item.content.includes('Saved in the machine')))break
  const second=await f.ui.resource.send(request,signal()) as typeof first
  assert.equal(second.complete,false);assert.deepEqual(second.spec.elements.root.children,['note','save'])
  assert.equal((await f.ui.surfaces.list()).length,0)
  f.resume();assert.equal((await running).status,'completed')
  const completed=await output(f,id)
  const [one,two]=await Promise.all([f.ui.resource.send(completed,signal()),f.ui.resource.send(completed,signal())])
  assert.deepEqual(one,two)
  assert.equal((await f.ui.surfaces.list()).length,1)
  assert.equal(f.machine.inspect(id).calls.filter(call=>call.target?.id==='model').length,1)
})

test('UI response authority is captured with the producing composition, not inferred from prose',async t=>{
  const f=await uiResponseFixture({granted:false});t.after(f.close)
  const id=await f.start();await f.machine.run(id)
  await assert.rejects(f.ui.resource.send(await output(f,id),signal()),/no matching installed UI/)
  assert.equal((await f.ui.surfaces.list()).length,0)
})

test('Tool-owned message IDs cannot manufacture output connections',async t=>{
  const f=await uiResponseFixture({fragmentId:'a-tool-selected-name/output/1'});t.after(f.close)
  const id=await f.start();await f.machine.run(id)
  const result=await f.ui.resource.send(await output(f,id),signal()) as {source?:SurfaceReference}
  assert.ok(result.source)
})

test('an old response stays readable but acquires no fresh authority after renderers or actions change',async t=>{
  const f=await uiResponseFixture();t.after(f.close)
  const id=await f.start();await f.machine.run(id)
  const changed=new UIHost(f.machine,f.clock,[{...jsonRenderer,version:'different'}]);t.after(()=>changed.close())
  const archived=await changed.resource.send(await output(f,id),signal()) as {before:string;after:string;complete:boolean;source?:unknown;spec?:unknown}
  assert.equal(archived.before,'Here is your note.')
  assert.equal(archived.after,'Saved in the machine when you submit.')
  assert.equal(archived.complete,true)
  assert.equal(archived.source,undefined,'The record is shown as it was; nothing is published again')
  assert.ok(archived.spec,'Its interface is shown read-only by the installed renderer')
  assert.equal((await changed.surfaces.list()).length,0)
  const denied=await uiResponseFixture({text:inlineText.replace("\"action\":\"machine.state.write\"","\"action\":\"computer.exec\"")});t.after(denied.close)
  const other=await denied.start();await denied.machine.run(other)
  const shown=await denied.ui.resource.send(await output(denied,other),signal()) as {source?:unknown;spec?:unknown}
  assert.equal(shown.source,undefined,'An action without its Tool admits no controls')
  assert.ok(shown.spec)
  assert.equal((await denied.ui.surfaces.list()).length,0)
})

test('a refused generation remains inspectable preview data and cannot admit actions',async t=>{
  const f=await uiResponseFixture({status:'refused',answerOnly:true});t.after(f.close)
  const id=await f.start();assert.equal((await f.machine.run(id)).status,'failed')
  const value=await f.ui.resource.send(await output(f,id,false),signal()) as {complete:boolean}
  assert.equal(value.complete,false)
  assert.equal((await f.ui.surfaces.list()).length,0)
})

test('inline parser uses bounded upstream patches and refuses malformed, quoted and incomplete content',()=>{
  assert.ok(readInlineSpec(inlineText,true)?.spec)
  assert.equal(readInlineSpec('```json\n{"root":"root"}\n```',true),undefined)
  assert.equal(readInlineSpec('````markdown\n'+inlineText+'\n````',true),undefined)
  assert.throws(()=>readInlineSpec(inlineText.replace('"form":{"key"','"/form":{"key"'),true),/uninitialized state binding/)
  for(const text of [inlineText.replace('```\nSaved','Saved'),inlineText.replace('"op":"add"','"op":"copy"'),
    inlineText.replace('"path":"/root"','"path":"/state/__proto__/x"'),inlineText.replace('"path":"/root"','"path":"/state/999999999/x"'),
    inlineText.replace('\n```\n','\nnot-json\n```\n')])assert.throws(()=>readInlineSpec(text,true))
})

test('catalog envelope fields in an inline spec refuse the entire publication, without losing its original response', async t => {
  const malformed = inlineText.replace('\n```\n', '\n'+JSON.stringify({op:'add',path:'/catalogId',value:'urn:berry:json-render:shadcn:1'})+'\n```\n')
  const f = await uiResponseFixture({text:malformed}); t.after(f.close)
  const id = await f.start(); await f.machine.run(id)
  await assert.rejects(f.ui.resource.send(await output(f,id),signal()),/catalogId and catalogVersion belong to the machine\.ui\.publish document envelope/)
  assert.equal((await f.ui.surfaces.list()).length,0)
  assert.equal((await f.machine.details(id)).outcome?.content,malformed)
  const block = fencedCode(malformed,'spec')!
  assert.equal(block.before,'Here is your note.')
  assert.equal(block.after,'Saved in the machine when you submit.')
  assert.equal(fencedCode('````markdown\n'+malformed+'\n````','spec'),undefined)
  assert.equal(fencedCode('```json\n{"type":"Card"}\n```','spec'),undefined)
  assert.equal(fencedCode('Reply\n```spec\n{"op":','spec')?.closed,false)
})
