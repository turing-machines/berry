import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import type {Json} from '../../machine/memory/value.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const components = await session.api.resource('components', session.signal) as any
  const selected = components.selections.find((item: any) => item.id === 'mcp')
  await session.api.resource('components',session.signal,{action:'permissions',version:components.permissions.selected.version,
    permissions:[...components.permissions.selected.permissions,'mcp.manage']})
  await session.api.resource('components', session.signal, {id: selected.id, version: selected.version,
    selection: {package: 'mcp', revision: '5', enabled: true, dependencies: selected.selection.dependencies,
      configuration: {connect: {transports: ['stdio'], tools: ['echo']}}}})
  await session.close()
  await session.launch()
  await session.connectLocal()
  const prepare = async(tool:string)=>{
  const source = `---
name: witness
description: Invoke an explicitly granted MCP operation without inference.
language: javascript
tools: [${tool}]
---
export default async function(input, tools) {return tools[${JSON.stringify(tool)}](input)}
`
  const content = await session.api.admit(buildComposition([{path: 'witness.md', content: source}], 'witness', [], [tool]), session.signal)
  return session.api.prepare(content,[tool],session.signal)
  }
  const preparation=await prepare('mcp.gateway'),management=await prepare('mcp.manage')
  let sequence = 0
  const invoke = async (input: Json, refused = false, administrative=false) => {
    const execution = await session.api.invoke((administrative?management:preparation).root, 'witness', 'mcp-witness-' + ++sequence, session.signal, input)
    const result = await session.wait(() => session.api.inspect(execution, session.signal), value => value.outcome !== null)
    assert.equal(result.outcome!.status, refused ? 'failed' : 'completed', JSON.stringify(result.outcome))
    return result.outcome!.content as any
  }
  // Controlled server code belongs to this workspace; no external endpoint,
  // account or dependency installation participates in the acceptance witness.
  const script = `const fs=require('fs'), readline=require('readline');
fs.appendFileSync('launches.txt','once\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
  const request=JSON.parse(line); if(request.id===undefined)return;
  let result;
  if(request.method==='initialize') result={protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'controlled',version:'1'}};
  else if(request.method==='tools/list') result={tools:[{name:'echo',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}}]};
  else {fs.appendFileSync('effects.txt',request.params.arguments.text+'\\n');result={content:[{type:'text',text:request.params.arguments.text}]}};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');
});`
  await writeFile(join(session.workspace, 'server.cjs'), script)
  const configuration = {id: 'fixture', transport: 'stdio', command: process.execPath, args: ['server.cjs'], tools: ['echo']}
  const taskDenied=await invoke({action:'connect',configuration},true)
  const denied = await invoke({action: 'connect', configuration: {...configuration, tools: ['*']}}, true,true)
  assert.ok(denied.error)
  await assert.rejects(readFile(join(session.workspace, 'launches.txt')), {code: 'ENOENT'})
  const first = JSON.parse((await invoke({action: 'connect', configuration},false,true)).parts[0].text)
  const call = (catalog: string, refused = false) => invoke({action: 'call', server: 'fixture', catalog, tool: 'echo', arguments: '{"text":"exact value"}'}, refused)
  assert.equal(JSON.parse((await call(first.catalog)).parts[0].text).result.content[0].text, 'exact value')
  await invoke({action: 'disconnect', server: 'fixture'},false,true)
  const second = JSON.parse((await invoke({action: 'connect', configuration},false,true)).parts[0].text)
  assert.notEqual(second.catalog, first.catalog)
  const stale = await call(first.catalog, true)
  assert.ok(stale.error)
  await session.evidence.json('catalogs', {first, second, stale})
  await session.close()
  await session.launch()
  await session.attachLocal()
  const after = await invoke({action: 'servers'})
  assert.deepEqual(after.servers, [])
  await session.evidence.json('result', {deniedBeforeStart: true,taskCannotManage:!!taskDenied, replaced: second.catalog !== first.catalog,
    staleRefused: !!stale.error, forgottenAfterRestart: after.servers.length === 0,
    effects: await readFile(join(session.workspace, 'effects.txt'), 'utf8'), launches: await readFile(join(session.workspace, 'launches.txt'), 'utf8')})
}
