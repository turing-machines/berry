import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {compose} from '../composition/compose.ts'
import {UIHost} from '../composition/ui-host.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'

const grants=["machine.ui.publish","machine.ui.inspect","machine.instance.send"]
async function fixture(store=new MemoryStore()) {
  let ui!:UIHost
  const chat:Binding={id:'chat',version:'1',definition:{name:'chat',description:'Controlled duplex conversation'},
    port:{input:true,output:true,limits:{messages:128,bytes:262144,pending:8}},resume:({state})=>state,
    step:({state,messages,results})=>({state,wait:true,consume:results.map(r=>r.id),consumeMessages:messages.map(m=>m.id),
      calls:messages.map(m=>({...m.content as {target:string;args:Json},output:(m.content as {target:string}).target==="machine.ui.publish"})),
      updates:results.map(r=>({kind:'message',content:{answer:r.outcome}}))})}
  const machine=await compose(store,m=>{ui=new UIHost(m,new SystemClock());return[chat,...ui.bindings]},2)
  const running=new Map<string,Promise<unknown>>()
  let closed=false
  const exchange=async(id:string,target:string,args:Json)=>{
    id=machine.queries.latest(id)
    const after=(await machine.read(id)).cursor
    await machine.send(id,{id:randomUUID(),content:{target,args}})
    if(!running.has(id))running.set(id,machine.run(id))
    for await(const page of machine.subscribe(id,{after,signal:AbortSignal.timeout(10000)})) {
      for(const record of page.records) {
        const value=record.content as any
        if(value?.answer)return value.answer as {status:string;content:any}
      }
    }
    throw Error('No UI operation result')
  }
  return {machine,ui,store,exchange,start:()=>machine.start('chat',undefined,grants,{calls:64,steps:192,concurrency:2,deadline:Date.now()+60000}),
    close:async()=>{if(closed)return;closed=true;for(const id of running.keys())if(!machine.inspect(id).outcome)await machine.cancel(id);
      await Promise.all(running.values());await ui.close();await machine.close()}}
}

test('agent reads accepted UI actions and replaces its own surface, with isolation, replay and restart',async t=>{
  const f=await fixture();t.after(f.close)
  const a=await f.start(), b=await f.start()
  const config={format:'html',document:'<!doctype html><title>Choice</title><p>Choose a site</p>',title:'Choice',fallback:'Choose a site',
    actions:[{name:'send',tool:"machine.instance.send",uses:2,access:{input:'instance'},limits:{calls:1,steps:3,concurrency:1,timeout:30000}}]}
  const source=(await f.exchange(a,"machine.ui.publish",config)).content
  assert.equal((await f.exchange(b,"machine.ui.inspect",{source})).status,'failed','A copied source cannot read another instance')
  assert.deepEqual((await f.exchange(b,"machine.ui.inspect",{})).content.items,[])
  assert.equal((await f.exchange(a,"machine.ui.inspect",{source:{surface:'invented',revision:1}})).status,'failed')
  assert.equal((await f.exchange(a,"machine.ui.inspect",{limit:9})).status,'failed','Observation pages have a finite allowance')
  const listing=(await f.exchange(a,"machine.ui.inspect",{})).content
  assert.equal(listing.items.length,1);assert.equal(listing.items[0].owned,true)
  const observed=await f.exchange(a,"machine.ui.inspect",{source})
  assert.equal(observed.status,'completed',JSON.stringify(observed))
  const before=observed.content
  assert.equal(before.current,true);assert.equal(before.interactions.items.length,0)
  assert.match(before.document.preview,/Choose a site/)
  assert.equal((await f.exchange(a,"machine.ui.inspect",{after:listing.cursor})).content.items.length,0)
  const input={content:{target:"machine.ui.inspect",args:{source}}}
  const delivered=(await f.machine.read(a)).cursor
  const action=await f.ui.surfaces.accept(source,'send',input,'user-choice')
  assert.equal((await f.machine.run(action.executionId!)).status,'completed')
  // The instance answers the delivered input on its own schedule; later
  // exchanges correlate by cursor, so wait for that answer first.
  answered:for await(const page of f.machine.subscribe(a,{after:delivered,signal:AbortSignal.timeout(10000)}))
    for(const record of page.records)if((record.content as any)?.answer)break answered
  const sender=f.machine.inspect(action.executionId!), delivery=sender.calls.find(call=>call.target?.id==="machine.instance.send")!
  const received=(await f.machine.read(a)).records.find(record=>record.direction==='input' && record.id.startsWith('ui-input:'))!
  assert.deepEqual(received.content,input.content,'UI delivery preserves the submitted value')
  assert.deepEqual(received.source,{execution:sender.id,instance:f.machine.queries.first(sender.rootId),call:delivery.id},
    'UI messages preserve the authenticated sender through the common Port provenance contract')
  assert.equal(received.correlation,action.id)
  const observation=(await f.exchange(a,"machine.ui.inspect",{source})).content
  assert.equal(observation.interactions.items.length,1)
  assert.match(observation.interactions.items[0].input.preview,/machine\.ui\.inspect/)
  assert.match(observation.interactions.items[0].outcome.preview,/completed/)
  const count=(await f.machine.read(a)).records.filter(r=>r.direction==='input').length
  assert.equal((await f.ui.surfaces.accept(source,'send',input,'user-choice')).executionId,action.executionId)
  assert.equal((await f.machine.read(a)).records.filter(r=>r.direction==='input').length,count,'A repeated receipt delivers no second input')
  const replaced=(await f.exchange(a,"machine.ui.publish",{...config,previous:source,title:'Selected',document:'<!doctype html><title>Selected</title><p>NOCTURNE</p>'})).content
  assert.equal(replaced.surface,source.surface);assert.equal(replaced.revision,source.revision+1)
  assert.equal((await f.exchange(a,"machine.ui.inspect",{source})).content.current,false)
  assert.equal((await f.exchange(a,"machine.ui.publish",{...config,previous:source})).status,'failed','Stale updates cannot overwrite')
  await f.close()
  const reopened=await fixture(new MemoryStore(await Array.fromAsync(f.store.read())));t.after(reopened.close)
  const successor=await reopened.machine.resume(a,{calls:64,steps:192,concurrency:2,deadline:Date.now()+60000})
  const retained=(await reopened.exchange(successor,"machine.ui.inspect",{source})).content
  assert.equal(retained.interactions.items[0].id,action.id)
  assert.equal(retained.owned,true,'Original ownership survives continuation')
  assert.equal((await reopened.exchange(successor,"machine.ui.inspect",{})).content.items[0].revision,replaced.revision)
})
