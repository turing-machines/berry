import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'harness-opening',version:'2',boundary:'desktop',modelMode:'live',timeoutMs:300000,
  evidenceBytes:67108864,
  description:'A discovered native harness opens and answers two explicit text messages through the installed desktop in an isolated Berry profile. Checks warm connection reuse and idle UI, without file work or replay of user requests.',
  async run(context) {
    const input=context.input as {nativeHome?:string}
    const desktop=await DesktopDriver.open(context,{credentials:[],...(input.nativeHome ? {nativeHome:input.nativeHome} : {})})
    await desktop.run('evals/journeys/harness-workflows.ts',{...context.input,openingOnly:true})
  },
  graders:[{id:'native-opening',version:'1',required:true,async assess(evidence) {
    const opening=await evidence.json<{documentPreserved:boolean;idle:boolean;timings:{prompt:string;readyMs:number;firstTextMs:number;completedMs:number}[]}>('desktop/opening-latency')
    const result=await evidence.json<{nativePrompts:number;permissions:number}>('desktop/opening-result')
    const feed=await evidence.json<{rows:{text:string}[]}>('desktop/conversation-feed')
    return {status:opening.documentPreserved && opening.idle && opening.timings.length===2
      && opening.timings.every(item=>item.readyMs>=0 && item.readyMs<5000 && item.firstTextMs>=0 && item.completedMs>=item.firstTextMs)
      && result.nativePrompts===2 && result.permissions===0
      && ['BERRY_PONG_ONE','BERRY_PONG_TWO'].every(reply=>feed.rows.some(row=>row.text.trim().startsWith(reply))) ? 'pass' : 'fail',
      explanation:'Two original native prompts completed through the isolated packaged client, reusing the confirmed connection. This does not qualify OAuth refresh races, arbitrary tasks or other native profiles.',
      evidence:['desktop/selection','desktop/opening-latency','desktop/opening-result','desktop/conversation-feed','desktop/history.bundle']}
  }}],
})
