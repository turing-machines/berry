import {join} from 'node:path'
import {EvidenceReader} from '../evidence.ts'
import {closedUsage} from '../accounting.ts'
import {importBundle} from '../../machine/memory/bundle.ts'
import type {CallDetails as Call} from '../../machine/control/call.ts'

// Read retained observations only. This never opens a runnable Machine or repeats
// an inference; it also works when the original routing quality grade is red.
export async function analyseRoutingTeam(trial:string){
  const evidence=await EvidenceReader.open(join(trial,'evidence')),result=await evidence.json<any>('results')
  const {memory,root}=importBundle(await evidence.bytes('history.bundle'))
  const commits:any[]=[];let ref:string|null=root
  while(ref){const commit=memory.get(ref)as any;commits.push(commit);ref=commit.previous?.$ref??null}
  const calls=new Map<string,Call>(),owners=new Map<string,string>(),events:any[]=[]
  for(const commit of commits.reverse())for(const event of commit.events){
    events.push(event)
    if(event.type==='execution.stepped')for(const call of event.calls){calls.set(call.id,call);owners.set(call.id,event.executionId)}
    if(event.type==='call.completed'&&calls.has(event.callId))calls.set(event.callId,{...calls.get(event.callId)!,outcome:memory.get(event.outcome)as any})
  }
  const choices=[...calls.values()].filter(call=>call.target?.definition.name==='route_choice')
  const classifications=[...calls.values()].filter(call=>call.target?.definition.name==='classify')
  const routing=[...calls.values()].filter(call=>call.target?.definition.name==='route_request')
  const routes=result.cases.map((item:any,index:number)=>{
    const route=item.routeCallId?calls.get(item.routeCallId):routing[index]
    if(!route)throw new Error('Original routing call is missing for '+item.id)
    const batches=choices.filter(choice=>owners.get(choice.id)===route.childId).map(choice=>{
      const input=memory.get(choice.args!)as any
      // Read the original schema as evidence, without rewriting past trials.
      const candidates=input.kind==='work'?input.options:input.candidates??[]
      const agents=input.kind==='agent'?input.options:input.agents??[]
      return {kind:input.kind??'combined',classifier:choice.outcome?.content,
        providerStatuses:classifications.filter(call=>owners.get(call.id)===choice.childId).map(call=>call.outcome?.status),
        candidateCount:candidates.length,agentCount:agents.length,
        originalProjectVisible:candidates.some((candidate:any)=>candidate.request?.preview.includes(item.project)),
        candidateProjects:candidates.map((candidate:any)=>candidate.request?.preview??null),agentNames:agents.map((agent:any)=>agent.name)}
    })
    return {id:item.id,passed:item.passed,decision:item.decision?.decision,expectedExecution:item.expectedExecution,
      actualExecution:item.decision?.executionId??null,deliveredToOriginal:item.deliveries,workerResult:item.workerResult,expectedResult:item.expectedResult,
      routeCallId:route.id,batches,originalProjectVisible:batches.some(batch=>batch.originalProjectVisible)}
  })
  const starts=events.filter(event=>event.type==='execution.started'&&event.parentCallId===null&&event.origin?.agent)
  let active=0,maximum=0
  for(const entry of result.timeline){active+=entry.event==='work-started'?1:-1;maximum=Math.max(maximum,active)}
  const usage=await evidence.json<any>('usage')
  return {routes,publicAgentStarts:starts.map(event=>({id:event.executionId,agent:event.origin.agent,input:memory.get(event.input)})),
    initialDistinctAgents:10,totalWorkerCalls:result.timeline.filter((entry:any)=>entry.event==='work-started').length,
    peakConcurrentWorkerCalls:maximum,activeAtEnd:active,
    classifierCalls:classifications.length,providerRequests:result.requests,
    closedUsage:await closedUsage(join(trial,'machine.sqlite'),usage.since,usage.budget_usd)}
}
