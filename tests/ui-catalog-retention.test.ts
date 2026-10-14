import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createCatalog,readCatalogArtifacts,readCapturedCatalogs,catalog} from '../adapters/json-render/catalog.ts'
import {jsonRenderFiles,jsonRenderPreviewFiles} from '../adapters/json-render/html.ts'
import {createJsonRenderer,jsonRenderer} from '../composition/ui-renderers.ts'
import {UIHost} from '../composition/ui-host.ts'
import {targetOf} from '../machine/control/step.ts'
import {address,type Json} from '../machine/memory/value.ts'
import {uiCatalogFixture, document} from './fixtures/ui-catalog.ts'
import {uiResponseFixture,inlineText} from './fixtures/ui-response.ts'
import {retainUICatalogs,verifyUICatalogs} from '../scripts/ui-catalogs.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'

const artifacts=readCatalogArtifacts()
test('distribution catalogs share verified immutable resources without sharing caller bytes or document state',()=>{
  const first=readCapturedCatalogs(),second=readCapturedCatalogs()
  assert.strictEqual(first,second)
  assert.ok(Object.isFrozen(first))
  for(const retained of [catalog,...first]){
    assert.ok(Object.isFrozen(retained))
    assert.ok(Object.isFrozen(retained.descriptor.components))
    assert.ok(Object.isFrozen(retained.documentSchema))
    assert.throws(()=>{(retained.documentSchema as Record<string,Json>).type='null'},TypeError)
    const before=retained.clientBytes,exported=retained.clientBytes
    exported.fill(0)
    assert.deepEqual(retained.clientBytes,before)
    const input=Buffer.from(JSON.stringify({catalogId:retained.descriptor.id,catalogVersion:retained.descriptor.version,
      spec:{root:'card',state:{owner:'first'},elements:{card:{type:'Card',props:{title:'Original'}}}}}))
    const owned=retained.readDocument(input)
    owned.spec.state.owner='changed'
    owned.spec.elements.card!.props.title='Changed'
    const other=retained.readDocument(input)
    assert.equal(other.spec.state.owner,'first')
    assert.equal(other.spec.elements.card!.props.title,'Original')
  }
})
for (const source of ['catalog', 'preview'] as const) test(`${source} byte consumers cannot change the retained catalog renderer`, () => {
  const retained = createCatalog(artifacts)
  const expected = Buffer.from(retained.clientBytes)
  const bytes = source === 'catalog' ? retained.clientBytes
    : jsonRenderPreviewFiles(retained).files.find(file => file.path === '/client.js')!.bytes
  bytes.fill(0)
  const reopened = jsonRenderPreviewFiles(retained).files.find(file => file.path === '/client.js')!.bytes
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  assert.equal(digest(reopened), digest(expected))
  assert.equal(retained.descriptor.version, catalog.descriptor.version)
})
function changed() {
  const {version:_,...descriptor}=JSON.parse(artifacts.descriptor)
  delete descriptor.components.Card
  descriptor.components.AgentPermissions.description = "Earlier conversation-only access description"
  const client=Buffer.concat([Buffer.from(artifacts.client),Buffer.from('\n/* catalog update */')])
  const version=createHash('sha256').update(JSON.stringify(descriptor)).update(client).update(artifacts.style).update(artifacts.stream).digest('hex')
  return {...artifacts,client,descriptor:JSON.stringify({...descriptor,version})}
}
test('standalone live permission controls refresh appearance without changing captured admission or authored applications',()=>{
  const retained=createCatalog(changed())
  const original={catalogId:retained.descriptor.id,catalogVersion:retained.descriptor.version,
    spec:{root:'access',state:{},elements:{access:{type:'AgentPermissions',props:{reason:'Use my connected account',suggestedTools:['images']}}}}}
  const bytes=Buffer.from(JSON.stringify(original)), before=Buffer.from(bytes)
  const files=jsonRenderFiles(bytes,retained)
  assert.deepEqual(files.actions,[])
  assert.deepEqual(files.files.find(item=>item.path==='/client.js')!.bytes,catalog.clientBytes)
  assert.deepEqual(files.files.find(item=>item.path==='/style.css')!.bytes,catalog.styleBytes)
  assert.deepEqual(bytes,before)
  assert.deepEqual(retained.readDocument(bytes).spec,original.spec)
  const authored={...original,spec:{...original.spec,state:{note:'Retained authored state'}}}
  assert.deepEqual(jsonRenderFiles(Buffer.from(JSON.stringify(authored)),retained).files.find(item=>item.path==='/client.js')!.bytes,retained.clientBytes)
  assert.throws(()=>jsonRenderFiles(Buffer.from(JSON.stringify({...original,catalogVersion:'unavailable'})),retained),/JSON-render/)
  assert.throws(()=>jsonRenderFiles(Buffer.from(JSON.stringify({...original,spec:{...original.spec,elements:{access:{type:'AgentPermissions',props:{...original.spec.elements.access.props,permissions:['images']}}}}})),retained),/JSON-render/)
})
const signal=()=>AbortSignal.timeout(10000)
async function output(f:Awaited<ReturnType<typeof uiResponseFixture>>,id:string,complete=true) {
  const records=(await f.machine.read(id)).records
  const record=(complete?records.find(item=>item.direction==='output' && typeof item.content==='object' && item.content!==null && 'type' in item.content && item.content.type==='response.completed'):undefined) ?? records.find(item=>item.direction==='output' && typeof item.content==='string')
  assert.ok(record)
  return {operation:'response',format:'json-render',executionId:id,recordId:record.id}
}

test('catalog snapshots are exact artifacts and unsupported stream code is never adopted',()=>{
  const next=createCatalog(changed())
  assert.notEqual(next.descriptor.version,catalog.descriptor.version)
  assert.throws(()=>createCatalog({...artifacts,client:Buffer.from('changed')}),/do not match/)
  const modified={...artifacts,stream:Buffer.from('different protocol')}
  assert.throws(()=>createCatalog(modified),/different stream protocol/)
  assert.ok(catalog.descriptor.components.Card)
  assert.equal(next.descriptor.components.Card,undefined)
})

test("an update keeps original publications and exact machine.ui.publish identities with one UI owner",async t=>{
  const f=await uiCatalogFixture();t.after(f.close)
  const published=await f.publish()
  const original=targetOf(f.ui.bindings.find(item=>item.id==="machine.ui.publish")!)
  const current=createJsonRenderer(createCatalog(changed()))
  // Match the complete original profile, including its HTML renderer.
  const {htmlRenderer}=await import('../composition/ui-renderers.ts')
  const retained=new UIHost(f.machine,f.clock,[htmlRenderer,current],[[htmlRenderer,jsonRenderer]])
  t.after(()=>retained.close())
  assert.deepEqual(targetOf(retained.retainedBindings[0]!),original)
  assert.notEqual(address(targetOf(retained.bindings[0]!)),address(original))
  const url=await retained.mount(published.source,'old-renderer')
  const html=await(await fetch(url)).text()
  assert.match(html,/Installed component catalog/)
  const client=await(await fetch(new URL('client.js',url))).arrayBuffer()
  assert.deepEqual(Buffer.from(client),Buffer.from(artifacts.client))
  assert.equal((await retained.surfaces.list()).length,1)
  const removed=new UIHost(f.machine,f.clock,[current]);t.after(()=>removed.close())
  await assert.rejects(removed.mount(published.source,'missing-original'),/unavailable or changed/)
})

test('completed model output selects its captured catalog and cannot acquire the newer schema',async t=>{
  const f=await uiResponseFixture();t.after(f.close)
  const id=await f.start();await f.machine.run(id)
  const current=createJsonRenderer(createCatalog(changed()))
  assert.throws(()=>current.response!.read(inlineText,true),/JSON-render/)
  const ui=new UIHost(f.machine,f.clock,[current],[[jsonRenderer]]);t.after(()=>ui.close())
  const request=await output(f,id)
  const value=await ui.resource.send(request,signal()) as {source:SurfaceReference}
  assert.ok(value.source)
  assert.equal((value as {complete?:boolean}).complete,true)
  const publication=await ui.surfaces.resolve(value.source)
  assert.equal((publication.document.content as {renderer:string}).renderer,catalog.descriptor.version)
  assert.deepEqual(await ui.resource.send(request,signal()),value)
  assert.equal(f.machine.inspect(id).calls.length,1)
  assert.equal((await ui.surfaces.list()).length,1)
})

test('a provisional old response selects an inert preview of its exact renderer',async t=>{
  const f=await uiResponseFixture({paused:true,answerOnly:true});t.after(f.close)
  const id=await f.start(),running=f.machine.run(id);await f.ready
  for await(const page of f.machine.subscribe(id,{signal:signal()}))if(page.records.some(item=>typeof item.content==='string'))break
  const ui=new UIHost(f.machine,f.clock,[createJsonRenderer(createCatalog(changed()))],[[jsonRenderer]]);t.after(()=>ui.close())
  const value=await ui.resource.send(await output(f,id,false),signal()) as {renderer:string;spec:Json}
  assert.equal(value.renderer,catalog.descriptor.version);assert.ok(value.spec)
  const {url}=await ui.resource.send({operation:'preview_template',format:'json-render',renderer:value.renderer},signal()) as {url:string}
  assert.deepEqual(Buffer.from(await(await fetch(new URL('client.js',url))).arrayBuffer()),Buffer.from(artifacts.client))
  assert.equal((await ui.surfaces.list()).length,0)
  await f.machine.cancel(id);await running
})

test('distribution resource carry is repeatable and captures survive the next packaging step',async t=>{
  const root=mkdtempSync(join(tmpdir(),'berry-ui-catalog-'));t.after(()=>rmSync(root,{recursive:true,force:true}))
  const save=(name:string,value:typeof artifacts)=>{
    const dir=join(root,name);mkdirSync(dir)
    for(const [file,bytes] of Object.entries({'catalog.json':value.descriptor,'client.js':value.client,'style.css':value.style,'stream.js':value.stream}))writeFileSync(join(dir,file),bytes)
    return dir
  }
  const original=save('original',artifacts),next=save('next',changed()),later=save('later',changed())
  await assert.rejects(()=>verifyUICatalogs(original,next),/omits an installed UI catalog/)
  assert.deepEqual(await retainUICatalogs(original,next),[catalog.descriptor.version])
  assert.deepEqual(await retainUICatalogs(original,next),[catalog.descriptor.version])
  assert.deepEqual(await retainUICatalogs(next,later),[catalog.descriptor.version])
  await assert.doesNotReject(()=>verifyUICatalogs(original,next))
  await assert.doesNotReject(()=>verifyUICatalogs(next,later))
  const restored=readCapturedCatalogs(pathToFileURL(join(later,'captured')+'/'))
  assert.equal(restored.length,1);assert.equal(restored[0]!.descriptor.version,catalog.descriptor.version)
  assert.deepEqual(restored[0]!.clientBytes,catalog.clientBytes)
  renameSync(join(next,'captured',catalog.descriptor.version),join(next,'captured','0'.repeat(64)))
  await assert.rejects(()=>verifyUICatalogs(next,later),/identity differs/)
  await assert.rejects(()=>retainUICatalogs(next,later),/identity differs/)
})


test('a retained Native preparation publishes through its exact catalog after runtime reopening',async t=>{
  const [{buildAssembly,openAssembly},{MemoryStore},{JavaScript},{buildComposition},{SystemClock}]=await Promise.all([
    import('../composition/assembly.ts'),import('../adapters/stores/memory.ts'),import('../adapters/code/javascript.ts'),
    import('../native/build.ts'),import('../adapters/clock/system.ts')])
  const directory=mkdtempSync(join(tmpdir(),'berry-ui-upgrade-'));t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const path=join(directory,'assembly.yaml')
  writeFileSync(path,"packages: {}\ncapabilities:\n  - machine.ui.publish\nentry: null\npermissions:\n  - machine.ui.publish\nlimits:\n  calls: 12\n  steps: 40\n  concurrency: 2\n  timeout: 30000\n")
  const assembly=await buildAssembly(path),clock=new SystemClock(),runtime=new JavaScript()
  let upgraded=false,ui!:UIHost
  const next=createJsonRenderer(createCatalog(changed()))
  const host:import('../composition/component-bindings.ts').MachineComponents={managed:true,
    bind(machine){ui=new UIHost(machine,clock,[upgraded?next:jsonRenderer],upgraded?[[jsonRenderer]]:[]);return ui.bindings},
    bindingsFor(_machine,bindings,expected){return bindings.map(binding=>{
      const target=expected.find(item=>item.id===binding.id)
      return ui.retainedBindings.find(item=>target && address(targetOf(item))===address(target))??binding
    })}}
  let store=new MemoryStore()
  let machine=(await openAssembly(store,assembly,host,{},async()=>{throw Error('No network in this witness')},runtime)).machine
  t.after(async()=>{await ui.close();await machine.close();await runtime.close()})
  const bytes=buildComposition([{path:'publish.md',content:`---
name: publish
description: Publish a retained catalog document.
language: javascript
tools: [{machine.ui.publish: {output: true}}]
port: {input: false, output: true, limits: {messages: 8, bytes: 65536, pending: 1}}
---
export default (input,tools)=>tools["machine.ui.publish"](input)`}],'publish',[],["machine.ui.publish"])
  const root=await machine.prepare(bytes,["machine.ui.publish"])
  const previous=machine.installations.find(item=>item.root===root)!.installation
  const original=previous.bindings.find(item=>item.id==="machine.ui.publish")!
  const documentation=ui.bindings.find(item=>item.id==="machine.ui.publish")!
  assert.ok('tool' in documentation && documentation.tool.content)
  const originalDocumentation=documentation.tool.content.root
  const readBytes=buildComposition([{path:'read.md',content:`---
name: read
description: Read the granted catalog without invoking its publisher.
language: javascript
tools: [load]
---
export default (input,tools)=>tools.load({from:input})`}],'read',[],["machine.ui.publish"])
  const readRoot=await machine.prepare(readBytes,["machine.ui.publish"])
  const previousReader=machine.installations.find(item=>item.root===readRoot)!.installation
  assert.ok(previousReader.exports.every(entry=>entry.permissions.includes("machine.ui.publish")), 'Nested work retains its admitted workflow authority')
  const input={format:'json-render',title:'Original',fallback:'Original',document:{catalogId:catalog.descriptor.id,catalogVersion:catalog.descriptor.version,
    spec:{root:'root',state:{},elements:{root:{type:'Card',props:{title:'Original catalog'}}}}}}
  const limits=()=>({calls:12,steps:40,concurrency:2,deadline:Date.now()+30000})
  const id=await machine.invoke(root,'publish',input,limits())
  assert.equal((await machine.run(id)).status,'completed')
  const observed=machine.inspect(id),records:string[]=[]
  for await(const record of store.read())records.push(record)
  await ui.close();await machine.close()
  upgraded=true;store=new MemoryStore(records)
  machine=(await openAssembly(store,assembly,host,{},async()=>{throw Error('No network in this witness')},runtime)).machine
  assert.equal(machine.installations.find(item=>item.root===root)!.available,true)
  assert.equal(machine.installations.find(item=>item.root===readRoot)!.available,true)
  assert.deepEqual(machine.installations.find(item=>item.root===readRoot)!.installation,previousReader)
  const reading=await machine.invoke(readRoot,'read',originalDocumentation,limits())
  const readOutcome=await machine.run(reading)
  assert.equal(readOutcome.status,'completed',JSON.stringify(readOutcome))
  assert.equal((readOutcome.content as {address:string}).address,originalDocumentation)
  assert.equal(machine.inspect(reading).calls.some(call=>call.target?.id==='machine.ui.publish'),false, 'Reading the catalog never invokes its publisher')
  assert.equal(address((readOutcome.content as {value:Json}).value),originalDocumentation)
  assert.deepEqual(machine.installations.find(item=>item.root===root)!.installation,previous)
  assert.deepEqual(machine.inspect(id),observed)
  assert.ok(machine.hasTarget(original))
  assert.notEqual(address(machine.targets.find(item=>item.id==="machine.ui.publish")!),address(original))
  const second=await machine.invoke(root,'publish',input,limits()),outcome=await machine.run(second)
  assert.equal(outcome.status,'completed',JSON.stringify(outcome))
  assert.deepEqual(machine.inspect(second).calls.find(item=>item.target?.id==="machine.ui.publish")!.target,original)
  assert.equal(((await ui.surfaces.resolve(outcome.content as SurfaceReference)).document.content as {renderer:string}).renderer,catalog.descriptor.version)
})

test('superseded catalog publications retain their exact visible document without action authority', async t => {
  const f = await uiCatalogFixture(); t.after(f.close)
  const {source} = await f.publish()
  const original = await f.ui.surfaces.resolve(source)
  const {surface, revision, owner, request, ...definition} = original
  await f.ui.surfaces.publish(owner, 'explicit-revision', {...definition, title: 'A later revision'}, source)
  const resolved = await f.ui.resource.send({operation: 'resolve', source}, signal()) as {current: boolean; snapshot: {spec: Json; renderer: string}}
  assert.equal(resolved.current, false)
  assert.deepEqual(resolved.snapshot.spec, document.spec)
  assert.equal(resolved.snapshot.renderer, catalog.descriptor.version)
  assert.deepEqual(await f.ui.surfaces.resolve(source), original)
  await assert.rejects(f.ui.mount(source, 'historical-action'), /Historical UI is inert/)
  await assert.rejects(f.ui.surfaces.accept(source, 'save', {key: 'old', version: 0, value: {}}, 'historical-write'), /Historical|current|revision/i)
})

test('retained file-only catalog documents project to canonical attachments without mounting or rewriting history',async t=>{
  const descriptor=JSON.parse(artifacts.descriptor)
  descriptor.components.ReferenceChip.schema.properties.reference={type:'object',properties:{kind:{const:'file'},part:{type:'object'}},required:['kind','part'],additionalProperties:false}
  delete descriptor.version
  const version=createHash('sha256').update(JSON.stringify(descriptor)).update(artifacts.client).update(artifacts.style).update(artifacts.stream).digest('hex')
  const captured=createCatalog({...artifacts,descriptor:JSON.stringify({...descriptor,version})}),renderer=createJsonRenderer(captured)
  const f=await uiCatalogFixture(undefined,[renderer]);t.after(f.close)
  const [{Memory},{exportBundle},{retainFile}]=await Promise.all([import('../machine/memory/memory.ts'),import('../machine/memory/bundle.ts'),import('../machine/files.ts')])
  const memory=new Memory(),file=await retainFile(async value=>memory.put(value),(async function*(){yield Buffer.from('image')})(),{mediaType:'image/png',filename:'image.png'})
  await f.machine.admit(exportBundle(memory,file.file.$ref))
  const parts=[{url:'https://example.test/original.mp4',mediaType:'video/mp4',filename:'original.mp4'},
    {file:file.file,mediaType:'image/png',filename:'image.png',bytes:file.manifest.bytes}]
  const document={catalogId:captured.descriptor.id,catalogVersion:version,spec:{root:'files',state:{},elements:{
    files:{type:'Stack',props:{},children:['video','image']},
    video:{type:'ReferenceChip',props:{title:'Video',detail:'Original result',reference:{kind:'file',part:parts[0]!}}},
    image:{type:'ReferenceChip',props:{title:'Image',detail:'Original result',reference:{kind:'file',part:parts[1]!}}}}}}
  const published=await f.publish({format:'json-render',title:'Original files',fallback:'Original files',document})
  assert.equal(published.outcome.status,'completed',JSON.stringify(published.outcome))
  const original=await f.ui.surfaces.resolve(published.source)
  for(const operation of ['resolve','mount']){
    const result=await f.ui.resource.send({operation,source:published.source,...(operation==='mount'?{mount:'files'}:{})},signal()) as Record<string,Json>
    assert.deepEqual(result.content,{parts});assert.equal(result.url,undefined)
  }
  const {surface,revision,owner,request,...definition}=original
  await f.ui.surfaces.publish(owner,'later-files',{...definition,title:'Later'},published.source)
  const historical=await f.ui.resource.send({operation:'resolve',source:published.source},signal()) as Record<string,Json>
  assert.deepEqual(historical.content,{parts});assert.equal(historical.current,false)
  assert.deepEqual(await f.ui.surfaces.resolve(published.source),original)
  const resources=(value:unknown)=>[{uri:'file:///index.json',mimeType:'application/json',blob:Buffer.from(JSON.stringify(value)).toString('base64')}]
  assert.equal(renderer.content!(resources({...document,spec:{...document.spec,state:{keep:'authored'}}}),'file:///index.json'),undefined)
  assert.throws(()=>renderer.content!(resources({...document,catalogVersion:'unavailable'}),'file:///index.json'),/JSON-render/)
})
