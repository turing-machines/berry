import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {compose} from '../../composition/compose.ts'
import {Host} from '../../composition/host.ts'
import {Agents} from '../../machine/agents.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {hostAgentLoader,hostAgentId,installHostAgent} from '../../tests/fixtures/host-agent.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'

export default async function run(session:DesktopSession){
  await session.connectLocal()
  const local=session.api
  const account:HostChannel={name:'account',read:async signal=>await local.resource('account',signal) as Json,
    send:async(value,signal)=>await local.resource('account',signal,value) as Json,
    async *subscribe(signal){for await(const value of local.observe('account',signal))yield value as Json}}
  const foreground=Promise.withResolvers<void>(),background=Promise.withResolvers<void>(),signals=new Map<string,AbortSignal>()
  const bindings:Binding[]=([['foreground',foreground],['background',background]] as const).map(([name,gate])=>({id:name,version:'controlled',
    tool:{definition:{name,description:'Controlled response lifetime'},execute:async(_args,call)=>{
      signals.set(name,call.signal);await gate.promise;call.signal.throwIfAborted();return{isError:false,content:name+' completed'}
    }}}))
  const chat:Binding={id:'chat',version:'controlled',definition:{name:'chat',description:'Controlled interruption conversation'},
    port:{input:true,output:true,limits:{messages:64,bytes:262144,pending:8}},
    interrupt:()=>({state:'interrupted',updates:[{kind:'message',content:{type:'response.interrupted'}}]}),
    step:({state,messages,results})=>({state:messages.length?'started':state,consume:results.map(item=>item.id),
      consumeMessages:messages.map(item=>item.id),calls:messages.length&&state===null?[{target:'background',async:true},{target:'foreground'}]:[],
      wait:!messages.length||state!==null,
      updates:messages.length?[{kind:'message',content:state===null?'Already visible skyline.':
        {type:'response.completed',response:{id:'continued',content:'Continuing the original work.'}}}]
        :results.length?[{kind:'message',content:{type:'response.completed',response:{id:'finished',content:'Original background finished.'}}}]:[]})}
  const clock=new SystemClock(),machine=await compose(new MemoryStore(),[chat,...bindings],2,{load:hostAgentLoader,clock})
  const entry={target:'chat',permissions:['foreground','background'],conversation:true as const}
  const limits={calls:16,steps:48,concurrency:2,timeout:240000}
  await installHostAgent(machine,entry)
  const agents=new Agents(machine,{entry,limits},clock),id=await agents.start(hostAgentId('chat'),undefined,'original')
  const token=randomBytes(32).toString('hex'),host=new Host(machine,{entry,executionId:id,limits,token,clientOrigin:new URL(session.page.url()).origin},clock,[account])
  const errors:string[]=[]
  session.page.on('pageerror',error=>errors.push(error.message))
  try{
    await session.connectRemote({url:await host.listen(),token,sameHost:true})
    const {page,expect}=session,main=page.locator('#workspace-main').first()
    const composer=main.getByRole('textbox',{name:'Message',exact:true}),stop=main.getByRole('button',{name:'Stop response',exact:true})
    await composer.fill('Create the site');await composer.press('Enter')
    await expect.poll(()=>signals.size).toBe(2)
    await expect(main.getByText('Already visible skyline.',{exact:true})).toBeVisible()
    const original=machine.inspect(id).calls.find(call=>call.async)!
    await composer.fill('Keep the current project')
    await expect(stop).toBeVisible();await stop.click()
    await expect(stop).toHaveCount(0)
    await expect(composer).toHaveValue('Keep the current project')
    assert.equal(signals.get('foreground')!.aborted,true);assert.equal(signals.get('background')!.aborted,false)
    assert.equal(machine.inspect(id).calls.find(call=>call.id===original.id)!.outcome,null)
    foreground.resolve()
    await session.evidence.save('stopped.png',await page.screenshot(),'image/png')
    await page.reload()
    await expect(composer).toHaveValue('Keep the current project')
    await expect(main.getByText('Already visible skyline.',{exact:true})).toHaveCount(1)
    await composer.press('Enter')
    await expect(main.getByText('Continuing the original work.',{exact:true})).toBeVisible()
    background.resolve()
    await expect(main.getByText('Original background finished.',{exact:true})).toHaveCount(1)
    assert.equal(machine.executions.length,1)
    assert.equal(machine.inspect(id).calls.filter(call=>call.async).length,1)
    assert.equal(machine.inspect(id).status,'idle')
    assert.deepEqual(errors,[])
    await session.evidence.json('result',{responseStopped:true,backgroundPreserved:true,draftRestored:true,partialTextRestored:true,
      sameExecution:true,backgroundCalls:1,completionCount:1,errors})
    await session.evidence.save('finished.png',await page.screenshot(),'image/png')
  }finally{
    foreground.resolve();background.resolve()
    await session.evidence.save('interruption-history.bundle',await machine.export(),'application/json')
    try{await session.attachLocal()}finally{await host.close();await machine.close()}
  }
}
