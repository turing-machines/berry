import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {SystemClock} from '../adapters/clock/system.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {ACPToolBridge} from '../components/acp/mcp.ts'

test('scoped MCP isolates native uses in one workspace and refuses foreign credentials, undeclared tools and repeated effects',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'berry-scoped-mcp-')),root=join(directory,'work')
  await mkdir(root)
  const workspace=new Workspace(root),environment=Object.fromEntries(Object.entries(process.env).filter(([name,value])=>value!==undefined
    && ['PATH','SYSTEMROOT','TEMP','TMP','USERPROFILE','HOME'].includes(name.toUpperCase()))) as Record<string,string>
  const computer=new LocalComputerResource('computer',environment,new SystemClock(),undefined,undefined,join(directory,'owners'),workspace)
  const bridges:ACPToolBridge[]=[]
  t.after(async()=>{await Promise.allSettled(bridges.map(item=>item.close()));await computer.close();await workspace.close();await rm(directory,{recursive:true,force:true})})
  const open=async(name:string,initialize=true)=>{
    const events:Record<string,unknown>[]=[],failed:string[]=[]
    const process=await computer.own(name,{command:computer.runtime,args:[fileURLToPath(new URL('../adapters/mcp/delegation-worker.ts',import.meta.url))],cwd:root,timeout:15000,bytes:1048576,inputBytes:262144})
    const bridge=new ACPToolBridge(process,[{name,description:'Captured '+name,input:{type:'string'}}],()=>true,async value=>{events.push(value as Record<string,unknown>)},()=>{failed.push('failed')})
    bridges.push(bridge)
    const ready=await bridge.ready
    const headers:Record<string,string>={'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+ready.token}
    const send=async(value:unknown)=>{
      const response=await fetch(ready.url,{method:'POST',headers,body:JSON.stringify(value),signal:AbortSignal.timeout(5000)})
      if(response.headers.has('mcp-session-id'))headers['Mcp-Session-Id']=response.headers.get('mcp-session-id')!
      return response.status===202 ? null : response.json() as Promise<Record<string,any>>
    }
    if(initialize){
      await send({jsonrpc:'2.0',id:0,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'Independent test',version:'1'}}})
      await send({jsonrpc:'2.0',method:'notifications/initialized'})
    }
    return {bridge,ready,send,events,failed,process}
  }
  const a=await open('alpha'),b=await open('beta')
  for(const [owner,name] of [[a,'alpha'],[b,'beta']] as const){
    const listed=await owner.send({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})
    assert.deepEqual(listed?.result.tools.map((item:{name:string})=>item.name),[name])
  }
  assert.equal((await fetch(a.ready.url,{method:'POST',headers:{Authorization:'Bearer '+b.ready.token}})).status,401)
  assert.equal((await fetch(a.ready.url,{method:'POST',headers:{Authorization:'Bearer '+a.ready.token,Origin:'https://foreign.invalid'}})).status,401)
  const foreign=await a.send({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'beta',arguments:{input:'forbidden'}}})
  assert.equal(foreign?.error.code,-32602);assert.equal(a.events.length,0)
  const request={jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'alpha',arguments:{input:'original'}}}
  const result=a.send(request)
  for(let i=0;i<300 && !a.events.length;i++)await delay(10)
  assert.deepEqual(a.events[0],{type:'acp.tool_request',request:'1',nativeRequest:3,name:'alpha',args:'original'})
  const outcome={status:'completed',content:{kept:'original'}}
  await a.bridge.answer({type:'acp.tool_result',request:'1',call:'actual-control-call',outcome})
  const returned=(await result)?.result
  assert.equal(returned.isError,false);assert.equal(returned.content.length,1);assert.equal(returned.content[0].type,'text')
  assert.deepEqual(JSON.parse(returned.content[0].text),outcome)
  assert.equal((await a.send(request))?.error.code,-32602)
  await assert.rejects(a.bridge.answer({type:'acp.tool_result',request:'1',call:'actual-control-call',outcome}),/pending request/)
  assert.equal(a.events.filter(item=>item.type==='acp.tool_request').length,1)
  assert.equal(b.events.length,0);assert.deepEqual(a.failed,[]);assert.deepEqual(b.failed,[])
  const cancelled=a.send({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'alpha',arguments:{input:'cancel'}}})
  void cancelled.catch(()=>{})
  for(let i=0;i<300 && a.events.filter(item=>item.type==='acp.tool_request').length<2;i++)await delay(10)
  await a.send({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:4}})
  for(let i=0;i<300 && !a.events.some(item=>item.type==='acp.tool_cancel');i++)await delay(10)
  assert.ok(a.events.some(item=>item.type==='acp.tool_cancel' && item.request==='2'))
  await a.bridge.answer({type:'acp.tool_result',request:'2',call:'cancelled-control-call',outcome:{status:'cancelled',content:null}})
  await cancelled.catch(()=>null)
  assert.equal(b.bridge.used,false)
  b.bridge.bind(()=>true,async value=>{b.events.push(value as Record<string,unknown>)},()=>b.failed.push('failed'))
  const original=b.send({jsonrpc:'2.0',id:10,method:'tools/call',params:{name:'beta',arguments:{input:'retained'}}})
  for(let poll=0;poll<300 && !b.events.length;poll++)await delay(5)
  assert.equal(b.bridge.used,true)
  await b.bridge.answer({type:'acp.tool_result',request:'1',call:'next-original',outcome})
  assert.equal((await original)?.result.isError,false)
  assert.throws(()=>b.bridge.bind(()=>true,async()=>{},()=>{}),/fresh native use/)
  assert.deepEqual(b.failed,[])
  const stdio=await open('gamma',false)
  const proxy=await computer.own('stdio-proxy',{command:computer.runtime,args:[fileURLToPath(new URL('../adapters/mcp/delegation-worker.ts',import.meta.url)),'--stdio-client'],
    cwd:root,timeout:10000,bytes:262144,inputBytes:65536},[{name:'BERRY_SCOPED_MCP_URL',value:stdio.ready.url},{name:'BERRY_SCOPED_MCP_TOKEN',value:stdio.ready.token}])
  t.after(()=>proxy.stop())
  let cursor=0,buffer=''
  const wire=async(id:number,method:string,params:unknown)=>{
    await proxy.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n',false,AbortSignal.timeout(5000))
    for(let i=0;i<100;i++){
      const page=await proxy.observe(cursor,100,AbortSignal.timeout(5000));cursor=page.cursor;buffer+=page.stdout;await proxy.discard(cursor)
      for(;;){const end=buffer.indexOf('\n');if(end<0)break;const value=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(value.id===id)return value}
      if(page.state==='exited')break
    }
    assert.fail('Original native stdio proxy did not respond')
  }
  await wire(0,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'Independent stdio',version:'1'}})
  assert.deepEqual((await wire(1,'tools/list',{})).result.tools.map((item:{name:string})=>item.name),['gamma'])
  const answer=wire(2,'tools/call',{name:'gamma',arguments:{input:'stdio'}})
  for(let i=0;i<300 && !stdio.events.length;i++)await delay(10)
  assert.equal(stdio.events[0]?.name,'gamma')
  await stdio.bridge.answer({type:'acp.tool_result',request:'1',call:'stdio-control-call',outcome})
  assert.deepEqual(JSON.parse((await answer).result.content[0].text),outcome)
  await proxy.stop();await proxy.done
  await Promise.all(bridges.map(item=>item.close()))
  assert.equal(a.process.finished,true);assert.equal(b.process.finished,true)
})
