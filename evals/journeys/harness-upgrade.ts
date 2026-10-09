import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {address} from '../../machine/memory/value.ts'

export default async function run(session:DesktopSession,input:{title:string;location:string;executable:string;previous:string}) {
  assert.ok(['Codex','Claude Code'].includes(input.title))
  await session.connectLocal();await allAgents(session.page)
  // Exercise the pinned predecessor with its own contract reader. Discovery
  // fields added by the candidate are not requirements for an older client.
  const {readHarnesses}=await import(pathToFileURL(join(input.previous,'resources/runtime/host/server/harnesses.ts')).href) as typeof import('../../server/harnesses.ts')
  const found=await session.wait(async()=>readHarnesses(await session.api.resource('harnesses',session.signal)),value=>!value.scanning)
  assert.ok(found.candidates.some(item=>item.title===input.title && item.location===input.location && item.path===input.executable))
  await session.page.getByRole('button',{name:`Add ${input.title} from ${input.location}`,exact:true}).click()
  await session.page.getByRole('button',{name:`Add and open ${input.title}`,exact:true}).click()
  await session.expect(session.page.getByRole('textbox',{name:'Message',exact:true})).toBeEditable({timeout:60000})
  await session.attachLocal()
  const agent=(await session.api.info(session.signal)).agents.find(item=>item.title===input.title)!
  assert.ok(agent?.available && agent.instanceId && agent.selection?.preparation)
  const instance=agent.instanceId,marker='upgrade-'+randomBytes(8).toString('hex'),replies:string[]=[]
  let outputs=0
  const send=async(text:string)=>{
    await session.page.getByRole('textbox',{name:'Message',exact:true}).fill(text)
    await session.page.getByRole('button',{name:'Send',exact:true}).click()
    const deadline=Date.now()+150000
    for(;;){
      session.signal.throwIfAborted()
      const records=await session.historyRecords(instance)
      const completed=records.filter(record=>record.direction==='output' && (record.content as {type?:string})?.type==='response.completed')
      const current=(await session.api.instances(session.signal)).find(item=>item.id===instance)!
      if(completed.length>outputs && current.status==='idle'){
        const reply=completed.slice(outputs).map(record=>(record.content as {response:{content:string}}).response.content).join('\n')
        outputs=completed.length;assert.ok(reply.includes(marker));replies.push(reply);return
      }
      assert.ok(Date.now()<deadline,'The original turn timed out; it will not be repeated')
      await delay(150,undefined,{signal:session.signal})
    }
  }
  await send(`Remember ${marker} for this conversation. Reply only with that marker. Do not use tools, inspect files or delegate.`)
  const before={info:await session.api.info(session.signal),instances:await session.api.instances(session.signal),
    preparations:await session.api.preparations(session.signal),history:await session.historyRecords(instance),
    execution:await session.api.inspect(instance,session.signal)}
  const retain=async(name:string,snapshot:typeof before)=>{
    // Original native outcomes, including authentication descriptors, already
    // live in the retained History. Checkpoints reference those exact values.
    await session.evidence.json(name,{...snapshot,execution:{...snapshot.execution,
      calls:snapshot.execution.calls.map(call=>({...call,outcome:call.outcome ? {$ref:address(call.outcome)} : null}))}},
    {publicSchemas:snapshot.preparations.flatMap(item=>item.installation.bindings.map(target=>target.definition))})
  }
  await retain('before',before)
  await session.page.getByRole('textbox',{name:'Message',exact:true}).fill('Draft retained across native upgrade')
  await session.close();session.selectCandidate();await session.launch();await session.attachLocal()
  const after={info:await session.api.info(session.signal),instances:await session.api.instances(session.signal),
    preparations:await session.api.preparations(session.signal),history:await session.historyRecords(instance),
    execution:await session.api.inspect(instance,session.signal)}
  await retain('after',after)
  const restored=after.info.agents.find(item=>item.id===agent.id)!
  assert.ok(restored?.available,restored?.reason)
  assert.deepEqual(restored.selection,agent.selection)
  assert.deepEqual(after.preparations.find(item=>item.root===agent.selection!.preparation),before.preparations.find(item=>item.root===agent.selection!.preparation))
  assert.deepEqual(after.history,before.history)
  assert.deepEqual(after.execution.target,before.execution.target)
  assert.deepEqual(after.execution.calls,before.execution.calls)
  assert.ok(after.instances.some(item=>item.id===instance))
  await allAgents(session.page)
  await session.page.getByTestId('agent-'+agent.id).getByRole('button',{name:'Open '+input.title,exact:true}).click()
  await session.expect(session.page.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('Draft retained across native upgrade')
  await send('What marker did I ask you to remember? Reply with that marker only. Do not use tools, inspect files or delegate.')
  assert.equal((await session.api.resource('account',session.signal) as {phase:string}).phase,'connected')
  await session.evidence.json('result',{preparationRetained:true,historyRetained:true,draftRetained:true,accountRetained:true,marker,replies})
  await session.evidence.save('after.png',await session.page.screenshot(),'image/png')
}
