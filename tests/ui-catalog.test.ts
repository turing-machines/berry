import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readDocument,descriptor} from '../adapters/json-render/catalog.ts'
import {uiCatalogFixture,document,configuration} from './fixtures/ui-catalog.ts'
import {jsonRenderer,a2uiRenderer,createA2UIRenderer,berryForms} from '../composition/ui-renderers.ts'
import {catalog as formsSchema} from '../adapters/a2ui/catalog.ts'
import {validateForms} from '../adapters/a2ui/protocol.ts'
import {a2uiSnapshotHTML} from '../adapters/a2ui/html.ts'
import type {Json} from '../machine/memory/value.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {readUIReference} from '../clients/app/src/ui-reference.ts'

const bytes=(value:unknown)=>Buffer.from(JSON.stringify(value))
test('installed catalog admits typed components and refuses missing, stale, unsafe and unbounded content',()=>{
  assert.equal(Object.keys(descriptor.components).length,38)
  assert.deepEqual(readDocument(bytes(document)).actions,['save'])
  const invalid=[{...document,catalogId:'remote'}, {...document,catalogVersion:'old'},
    {...document,spec:{...document.spec,elements:{...document.spec.elements,note:{type:'Unknown',props:{}}}}},
    {...document,spec:{...document.spec,elements:{...document.spec.elements,note:{type:'Input',props:{label:'Note',name:'note',value:{$bindState:'/missing'}}}}}},
    {...document,spec:{...document.spec,state:{...document.spec.state,form:{key:'catalog-record',version:0,value:{note:7}}}}},
    {...document,spec:{...document.spec,elements:{...document.spec.elements,root:{type:'Card',props:{},children:['root']}}}},
    {...document,spec:{...document.spec,elements:{...document.spec.elements,save:{type:'Button',props:{label:'Save'},on:{press:{action:'navigate',params:{path:'https://example.com'}}}}}}},
    {...document,spec:{...document.spec,elements:{...document.spec.elements,note:{type:'Input',props:{label:'Note',name:'note',value:{$bindState:'/__proto__/x'}}}}}},
  ]
  for(const value of invalid)assert.throws(()=>readDocument(bytes(value)),/JSON-render/)
  assert.throws(()=>readDocument(Buffer.alloc(262145)),/256 KiB/)
})

test('catalog reference chips accept existing work and files without action bindings or executable destinations', () => {
  const references = [{kind: 'instance', id: 'machine/execution/42'},
    {kind: 'file', part: {file: {$ref: 'sha256:' + 'a'.repeat(64)}, mediaType: 'text/plain', filename: 'notes.txt', bytes: 14}},
    {kind: 'file', part: {url: 'https://example.com/original.mp4', mediaType: 'video/mp4', filename: 'original.mp4'}},
    {kind: 'file', part: {raw: 'aGVsbG8=', mediaType: 'text/plain', filename: 'hello.txt'}}]
  const publication = (reference: unknown) => ({catalogId: descriptor.id, catalogVersion: descriptor.version,
    spec: {root: 'ref', state: {}, elements: {ref: {type: 'ReferenceChip', props: {title: 'Observed work', detail: 'Open retained data', reference}}}}})
  for (const reference of references) {
    assert.deepEqual(readDocument(bytes(publication(reference))).actions, [])
    assert.deepEqual(readUIReference(reference), reference)
  }
  for (const reference of [{kind: 'agent', id: 'create-new'}, {kind: 'instance', id: 'javascript:alert(1)'},
    {...references[0], tool: "machine.execution.start"},
    ...['http://example.com/video.mp4', 'https://name:secret@example.com/video.mp4', 'javascript:alert(1)'].map(url => ({kind: 'file', part: {url, mediaType: 'video/mp4'}})),
    {kind: 'file', part: {raw: 'not base64', mediaType: 'text/plain'}},
    {kind: 'file', part: {url: 'https://example.com/video.mp4', mediaType: 'video'}},
    {kind: 'file', part: {raw: 'aGVsbG8=', url: 'https://example.com/video.mp4', mediaType: 'text/plain'}},
    {kind: 'file', part: {...references[1]!.part, file: {$ref: 'not-content'}}}]) {
    assert.throws(() => readDocument(bytes(publication(reference))), /JSON-render/)
    assert.throws(() => readUIReference(reference))
  }
})

test('permission cards propose context without authored authority, foreign instance selection or automatic actions', () => {
  const publication = (props: unknown) => ({catalogId: descriptor.id, catalogVersion: descriptor.version,
    spec: {root: 'access', state: {}, elements: {access: {type: 'AgentPermissions', props}}}})
  const props = {reason: 'Create imagery for the site', suggestedTools: ['higgsfield.mcp']}
  assert.deepEqual(readDocument(bytes(publication(props))).actions, [])
  for (const extra of [{instanceId: 'some-other-work'}, {permissions: ['higgsfield.mcp']}, {approved: true}, {version: 0}])
    assert.throws(() => readDocument(bytes(publication({...props, ...extra}))), /JSON-render/)
  assert.throws(() => readDocument(bytes(publication({...props, suggestedTools: Array(33).fill('tool')}))), /JSON-render/)
})

test('two existing agents reuse a catalog without building or installing; actions retain exact inputs through restart',async t=>{
  const first=await uiCatalogFixture();t.after(first.close)
  const published=await first.publish()
  assert.equal(published.outcome.status,'completed',JSON.stringify(published.outcome))
  assert.deepEqual(first.machine.inspect(published.executionId).calls.map(call=>call.target?.id),["machine.ui.publish"])
  assert.deepEqual((await first.machine.read(published.executionId)).records.filter(item=>item.direction==='output').map(item=>item.content),[{presentation:[published.source]}])
  const second=await first.publish(configuration,'second')
  assert.equal(second.outcome.status,'completed')
  assert.notEqual(second.source.surface,published.source.surface)
  const source=published.source,input={key:'catalog-record',version:0,value:{note:'retained'}}
  const action=await first.ui.surfaces.accept(source,'save',input,'one-write')
  assert.equal((await first.machine.run(action.executionId!)).status,'completed')
  assert.equal(first.machine.installations.length,0)
  const url=await first.ui.mount(source,'inspect')
  assert.match(await(await fetch(url)).text(),/ui-spec/)
  const records:string[]=[];for await(const record of first.store.read())records.push(record)
  await first.close()
  const reopened=await uiCatalogFixture(new MemoryStore(records));t.after(reopened.close)
  const retry=await reopened.ui.surfaces.accept(source,'save',input,'one-write')
  assert.equal(retry.executionId,action.executionId)
  assert.deepEqual((await reopened.machine.state!.get('user','catalog-record')).value,{note:'retained'})
  assert.equal(reopened.machine.installations.length,0)
})

test('a catalog does not grant actions and changed renderer versions fail explicitly',async t=>{
  const f=await uiCatalogFixture();t.after(f.close)
  for(const input of [{...configuration,format:'uninstalled'}, {...configuration,presentation:[]},
    {...configuration,actions:configuration.actions.map(action=>({...action,tool:'delete_everything'}))},
    {...configuration,document:{...document,catalogVersion:'changed'}}]) {
    const refused=await f.publish(input)
    assert.equal(refused.outcome.status,'failed')
    assert.equal((await f.machine.read(refused.executionId)).records.filter(item=>item.direction==='output').length,0)
    assert.equal((await f.ui.surfaces.list()).length,0)
  }
  const failed=await f.publish({...configuration,actions:[]})
  assert.equal(failed.outcome.status,'failed')
  assert.match(JSON.stringify(failed.outcome.content),/not bound/)
  assert.equal((await f.ui.surfaces.list()).length,0,'Invalid documents cannot leave a publication behind')
  const underfunded=await f.publish({...configuration,actions:configuration.actions.map(action=>({...action,limits:{...action.limits,steps:1}}))})
  assert.equal(underfunded.outcome.status,'failed')
  assert.match(JSON.stringify(underfunded.outcome.content),/two steps/)
  const published=await f.publish()
  const records:string[]=[];for await(const record of f.store.read())records.push(record)
  await f.close()
  const changed=await uiCatalogFixture(new MemoryStore(records),[{...jsonRenderer,version:'changed'}]);t.after(changed.close)
  await assert.rejects(changed.ui.mount(published.source,'changed'),/unavailable or changed/)
})

test('structured delivery uses the installed renderer codec for A2UI as well as json-render',async t=>{
  const f=await uiCatalogFixture(new MemoryStore(),[jsonRenderer,a2uiRenderer]);t.after(f.close)
  const shown=await f.publish({format:'a2ui',title:'A2UI',fallback:'A complete protocol document',document:[
    {version:'v0.9.1',createSurface:{surfaceId:'form',catalogId:berryForms.id}},
    {version:'v0.9.1',updateComponents:{surfaceId:'form',components:[{id:'root',component:'Text',text:'Structured A2UI'}]}}
  ]})
  assert.equal(shown.outcome.status,'completed',JSON.stringify(shown.outcome))
  assert.equal((await f.ui.surfaces.resolve(shown.source)).document.format,'a2ui')
  assert.match(await(await fetch(await f.ui.mount(shown.source,'a2ui'))).text(),/Structured A2UI/)
})

test('independent A2UI catalogs register schema and renderer together without changing the protocol core',async()=>{
  const id='urn:test:a2ui:compact:1'
  const schema={...(formsSchema as Record<string,Json>),$id:id,catalogId:id}
  const compact={...berryForms,id,version:'compact-1',title:'Compact catalog',schema,validate:validateForms,render:a2uiSnapshotHTML}
  const renderer=createA2UIRenderer([berryForms,compact])
  assert.equal(renderer.catalogs!.length,2)
  const content=[{version:'v0.9.1',createSurface:{surfaceId:'compact',catalogId:id}},
    {version:'v0.9.1',updateComponents:{surfaceId:'compact',components:[{id:'root',component:'Text',text:'A second installed catalog'}]}}].map(item=>JSON.stringify(item)).join('\n')
  const files=await renderer.prepare([{uri:'file:///form.jsonl',mimeType:'application/jsonl',blob:Buffer.from(content).toString('base64')}],'file:///form.jsonl')
  assert.match(Buffer.from(files.files[0]!.bytes).toString(),/A second installed catalog/)
  assert.throws(()=>createA2UIRenderer([compact,compact]),/registration/)
})
