import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {mcpAppFixture} from '../tests/fixtures/mcp-app.ts'
import {Host} from '../composition/host.ts'
const directory=mkdtempSync(join(tmpdir(),'berry-mcp-app-ui-'))
console.log(`MCP Apps browser witness: ${directory}`)
const fixture=await mcpAppFixture(),published=await fixture.publish()
const {serveAssets}=await import(new URL('../clients/desktop/assets.mjs',import.meta.url).href)
const assets=await serveAssets(resolve('clients/app/dist'),0),token=randomBytes(32).toString('hex')
// This AppBridge witness supplies its own bounded account observation; it does
// not exercise Cloud login or use the user's account.
const account = {contract:'berry-cloud-account-v1',origin:'https://account.example',phase:'connected',message:'Controlled AppBridge account',busy:false,
  accountId:'mcp-app-witness',machineId:fixture.machine.id,access:{until:Date.now()+240000}}
const accountChannel = {name:'account',read:async()=>account,send:async()=>{throw Error('No account actions in this witness')},
  async *subscribe(signal:AbortSignal){yield account;if(!signal.aborted)await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}))}}
const host=new Host(fixture.machine,{token,entry:fixture.entry,executionId:published.executionId,clientOrigin:assets.url,
  limits:{calls:16,steps:48,concurrency:1,timeout:30000}},fixture.clock,[fixture.ui.resource,accountChannel])
try{
  const machine=await host.listen(),configuration=join(directory,'configuration.json')
  writeFileSync(configuration,JSON.stringify({client:assets.url,machine,token,artifacts:directory}),{mode:0o600})
  const child=spawn(process.execPath,['clients/app/scripts/mcp-app.mjs',configuration],{stdio:'inherit',timeout:120000})
  assert.equal(await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)}),0)
  assert.deepEqual((await fixture.machine.state!.get('user','ui-notes')).value,['official SDK note','survives lost reply'])
  assert.equal(fixture.machine.executions.length,3)
  console.log('PASS: official MCP App SDK ↔ AppBridge ↔ retained native action; no ambient grants; lost reply/restart preserves one effect')
}finally{await host.close();await fixture.close();await assets.close()}
