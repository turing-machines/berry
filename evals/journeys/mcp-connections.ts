import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import type {Json} from '../../machine/memory/value.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const script = `const fs=require('fs'), readline=require('readline'), name=process.argv[2], modern=name==='modern';
fs.appendFileSync(name+'-launches.txt','once\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
  const request=JSON.parse(line); if(request.id===undefined)return;
  if(modern && request.params?._meta?.['io.modelcontextprotocol/protocolVersion']!=='2026-07-28') {
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32022,message:'Modern protocol required',data:{supported:['2026-07-28'],requested:request.params?.protocolVersion ?? 'missing'}}})+'\\n');return;
  }
  let result;
  if(request.method==='server/discover') {if(!modern){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32601,message:'Legacy peer'}})+'\\n');return;}result={supportedVersions:['2026-07-28'],capabilities:{tools:{}},serverInfo:{name:'controlled-modern',version:'1'}};}
  else if(request.method==='initialize') result={protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'controlled',version:'1'}};
  else if(request.method==='tools/list') {fs.appendFileSync(name+'-lists.txt','once\\n'); result={tools:[{name:'echo',inputSchema:{type:'object',$defs:{text:{type:'string',minLength:2}},properties:{text:{$ref:'#/$defs/text'}},required:['text'],additionalProperties:false}}]};}
  else {fs.appendFileSync(name+'-effects.txt',request.params.arguments.text+'\\n');result={content:[{type:'text',text:request.params.arguments.text}]}};
  if(modern){result.resultType='complete';if(request.method==='tools/list'){result.ttlMs=60000;result.cacheScope='private';}}
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');
});`
  await writeFile(join(session.workspace, 'mcp-peer.cjs'), script)
  const configuration = (id: string) => ({id, transport: 'stdio', command: process.execPath, args: ['mcp-peer.cjs', id], tools: ['echo']})
  const components = await session.api.resource('components', session.signal) as any
  const pkg = components.packages.find((item: any) => item.id === 'mcp')
  assert.ok(pkg)
  const selected = components.selections.find((item: any) => item.id === 'mcp')
  await session.api.resource('components',session.signal,{action:'permissions',version:components.permissions.selected.version,
    permissions:[...components.permissions.selected.permissions,'mcp.manage']})
  await session.api.resource('components', session.signal, {id: selected.id, version: selected.version,
    selection: {package: pkg.id, revision: pkg.revision, enabled: true, dependencies: selected.selection.dependencies,
      configuration: {servers: [configuration('resident'), configuration('modern')], connect: {transports: ['stdio'], tools: ['echo']}}}})
  const configured = await session.api.resource('components', session.signal) as any
  await session.api.resource('components', session.signal, {action: 'permissions', version: configured.permissions.selected.version,
    permissions: [...new Set([...configured.permissions.selected.permissions, 'mcp.gateway', 'mcp.manage'])]})
  await session.close(); await session.launch(); await session.connectLocal()
  const read = (name: string) => readFile(join(session.workspace, name + '.txt'), 'utf8')
  assert.equal(await read('resident-launches'), 'once\n')
  assert.equal(await read('resident-lists'), 'once\n', 'Activation loads schemas before agent calls')
  const source = `---
name: witness
description: Select and invoke an original operation through ordinary Control.
language: javascript
catalog: true
tools: [mcp.manage]
port:
  input: true
  output: true
  limits: {messages: 8, bytes: 16384, pending: 2}
---
export default async function(input, tools, context) {
  if(input.action) {
    const result = await tools['mcp.manage'](input);
    return input.action === 'servers' ? {connections: result.connections.map(item => ({id: item.id}))} : result;
  }
  const selected = context.catalog().find(tool => tool.binding === 'mcp.gateway' && tool.operation === input.operation);
  if (!selected) throw new Error('Operation is unavailable in this invocation');
  if(input.hold) {context.emit({selected}); await context.receive();}
  return tools[selected.name](input.arguments);
}`
  const content = await session.api.admit(buildComposition([{path: 'witness.md', content: source}], 'witness', [], ['mcp.manage']), session.signal)
  const preparation = await session.api.prepare(content, ['mcp.gateway', 'mcp.manage'], session.signal)
  let sequence = 0
  const start = (input: Json) => session.api.invoke(preparation.root, 'witness', 'mcp-witness-' + ++sequence, session.signal, input)
  const finish = async (execution: string, refused = false, selectedOperation = false) => {
    const result = await session.wait(() => session.api.inspect(execution, session.signal), value => value.outcome !== null)
    assert.equal(result.outcome!.status, refused ? 'failed' : 'completed', JSON.stringify(result.outcome))
    const calls = await session.api.calls(execution, session.signal)
    assert.ok(calls.calls.every(call => !/^mcp_[a-f0-9]{32}$/.test(call.name ?? '')), 'MCP calls retain original operation names')
    if (selectedOperation) {
      const operation = calls.calls.find(call => call.name === 'echo')
      assert.ok(operation, 'The selected MCP operation is visible by its original name')
      assert.equal(operation.title, 'echo')
    }
    return result.outcome!.content as any
  }
  const invoke = async (input: Json, refused = false) => finish(await start(input), refused,
    !!input && typeof input === 'object' && 'operation' in input)
  await invoke({operation: 'resident/echo', arguments: {text: 'before restart'}})
  await invoke({operation: 'modern/echo', arguments: {text: 'modern before restart'}})
  assert.equal(await read('modern-launches'), 'once\n')
  assert.equal(await read('resident-lists'), 'once\n')
  await invoke({action: 'connect', configuration: {...configuration('dynamic'), tools: ['*']}}, true)
  await assert.rejects(read('dynamic-launches'), {code: 'ENOENT'})
  await invoke({action: 'connect', configuration: configuration('dynamic')})
  await invoke({operation: 'dynamic/echo', arguments: {text: 'exact value'}})
  const held = await start({operation: 'dynamic/echo', arguments: {text: 'must not repeat'}, hold: true})
  const original = await session.wait(() => session.api.read(held, 0, session.signal), page => page.records.some(record => record.direction === 'output'))
  await invoke({action: 'disconnect', server: 'dynamic'})
  await invoke({action: 'connect', configuration: configuration('dynamic')})
  await session.api.send(held, {id: 'continue', content: 'Continue the exact selected operation'}, session.signal)
  const stale = await finish(held, true, true)
  assert.match(JSON.stringify(stale), /catalog changed/)
  await session.evidence.json('catalogs', {original, stale})
  await session.close(); await session.launch(); await session.attachLocal()
  const after = await invoke({action: 'servers'})
  assert.deepEqual(after.connections.map((connection: any) => connection.id).sort(), ['modern', 'resident'].sort())
  await invoke({operation: 'resident/echo', arguments: {text: 'after restart'}})
  await invoke({operation: 'modern/echo', arguments: {text: 'modern after restart'}})
  await session.evidence.json('services', await session.api.resource('services', session.signal))
  await session.evidence.json('result', {deniedBeforeStart: true, staleRefused: true, forgottenAfterRestart: true, residentRestored: true,
    modernEffects: await read('modern-effects'), modernLaunches: await read('modern-launches'), modernLists: await read('modern-lists'),
    effects: await read('dynamic-effects'), launches: await read('dynamic-launches'), residentEffects: await read('resident-effects'),
    residentLaunches: await read('resident-launches'), residentLists: await read('resident-lists')})
}
