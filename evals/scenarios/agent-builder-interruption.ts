import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {developmentOutcome, agentEntry, continuation} from './agent-builder/deliver.ts'

export default scenario({id:'agent-builder-interruption',version:'1',boundary:'api',modelMode:'live',
  timeoutMs:1200000,evidenceBytes:268435456,
  description:'Shipped Builder with real inference and actual isolated workspace Tools: interrupt the foreground after async admission, continue, verify one delivered agent and its behavior after reopening.',
  async run(context){
    const budget=String(context.input.budgetUSD)
    assert.ok(Number(budget)>0&&Number(budget)<=2,'Explicit bounded model allowance')
    const driver=await MachineDriver.open({...context,executionProfile:{budgetUSD:budget}},'examples/machines/agent-builder/machine.yaml')
    const publicAgents=(await driver.api.info(context.signal)).agents
    const agent=publicAgents.find(item=>item.name==='agent-builder')
    assert.ok(agent,JSON.stringify(publicAgents.map(item=>({name:item.name,title:item.title}))))
    const id=await driver.api.openAgent(agent.id,context.signal);driver.track(id)
    const goal='Create and install an agent named audit_title. It accepts a plain string, trims its surrounding whitespace, converts it to uppercase and returns it prefixed with exactly TITLE: and one space. Use deterministic code. No UI, service, schedule, network, media generation or external dependencies. Verify the actual behavior before installing it.'
    await context.evidence.json('goal',goal)
    await driver.api.send(id,{id:'original-goal',content:goal},context.signal)
    const admitted=await driver.wait(id,view=>view.calls.some(call=>call.async&&!call.outcome))
    const original=admitted.calls.find(call=>call.async&&!call.outcome)!
    assert.equal(original.target?.definition.name,'develop');assert.ok(original.childId)
    await context.evidence.json('before-stop',admitted)
    await driver.api.interrupt(id,context.signal)
    const stopped=await driver.api.inspect(id,context.signal)
    assert.equal(stopped.outcome,null)
    assert.equal(stopped.calls.find(call=>call.id===original.id)!.outcome,null)
    assert.equal((await driver.api.inspect(original.childId,context.signal)).outcome,null)
    await context.evidence.json('after-stop',stopped)
    await driver.api.send(id,{id:'continue-original',content:'Continue the original task. Do not restart development or create another copy; I only stopped the foreground response. Wait for the existing worker and report its actual result.'},context.signal)
    const final=await driver.wait(id,view=>{
      assert.equal(view.outcome,null,'The conversation must retain its original execution')
      assert.equal(view.calls.filter(continuation).length,1,'This bounded task must keep its original single develop call')
      return view.status==='idle'&&developmentOutcome(view.calls)!==undefined
    })
    const outcome=developmentOutcome(final.calls)
    await context.evidence.json('development',outcome)
    assert.equal(outcome?.status,'completed',JSON.stringify(outcome))
    const receipt=outcome!.content as {preparation:string;agents:string[]}
    assert.ok(receipt.preparation&&receipt.agents?.some(name=>name==='audit_title'),JSON.stringify(receipt))
    const entry=await agentEntry(driver,receipt.preparation,'audit_title',context.signal)
    for(const reopened of [false,true]){
      if(reopened)await driver.reopen()
      const call=await driver.invoke(receipt.preparation,entry,'  Berry works  ',reopened?'restored-use':'first-use')
      const result=await driver.wait(call)
      await context.evidence.json(reopened?'restored-use':'first-use',result)
      assert.deepEqual(result.outcome,{status:'completed',content:'TITLE: BERRY WORKS'})
    }
    await context.evidence.json('acceptance',{passed:true,root:id,call:original.id,child:original.childId,receipt})
  },
  graders:[{id:'shipped-builder-continuity',version:'1',required:true,async assess(evidence){
    const result=await evidence.json<{passed:boolean}>('acceptance')
    return{status:result.passed?'pass':'fail',explanation:'Real shipped Builder keeps its original development across foreground interruption, independently verifies and installs one working agent, which remains callable after restart. Original model cancellation and Usage evidence are retained separately.',
      evidence:['goal','before-stop','after-stop','development','first-use','restored-use','acceptance','machine/usage','history.bundle']}
  }}],
})
