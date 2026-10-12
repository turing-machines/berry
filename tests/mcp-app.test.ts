import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mcpAppRenderer} from '../composition/ui-renderers.ts'
import {mcpAppFixture} from './fixtures/mcp-app.ts'
import {appDocument} from '../adapters/mcp-app/document.ts'

test('MCP App resources bind ordinary native actions and receive a restrictive iframe policy',async t=>{
  const f=await mcpAppFixture();t.after(f.close)
  const {source}=await f.publish()
  const url=await f.ui.mount(source,'app')
  const response=await fetch(url)
  assert.equal(response.status,200)
  assert.match(response.headers.get('content-security-policy')!,/connect-src 'none'/)
  assert.match(response.headers.get('content-security-policy')!,/frame-src 'self'/)
  assert.match(response.headers.get('content-type')!,/text\/html/)
  assert.match(await response.text(),/sandbox-proxy-ready/)
  assert.equal((await fetch(url+'sdk.js')).status,200)
  assert.equal(f.machine.executions.length,1)
  const mounted=await f.ui.resource.send({operation:'mount',source,mount:'with-initial'},new AbortController().signal) as any
  assert.deepEqual(mounted.initial.toolInput,{arguments:{note:'initial data'}})
  await assert.rejects(f.ui.surfaces.accept(source,"machine.state.write",{key:'escape'},'deny'),/not granted/)
  const action=await f.ui.surfaces.accept(source,'save',{note:'native MCP action'},'call')
  await f.machine.run(action.executionId!)
  assert.deepEqual((await f.machine.state!.get('user','ui-notes')).value,['native MCP action'])
  const wrong=f.resources.map(resource=>({...resource,mimeType:'text/html'}))
  assert.throws(()=>mcpAppRenderer.prepare(wrong,'ui://notes/index.html'),/profile/)
  assert.throws(()=>mcpAppRenderer.prepare(f.resources,'file:///index.html'),/ui:\/\//)
})

test('MCP initial results cannot bypass their preceding input',()=>{
  assert.throws(()=>appDocument(Buffer.from(JSON.stringify({resourceUri:'ui://notes/index.html',toolResult:{content:[]}}))),/preceding tool input/)
})
