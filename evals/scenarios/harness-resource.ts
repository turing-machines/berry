import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'harness-resource',version:'1',boundary:'desktop',modelMode:'live',timeoutMs:600000,evidenceBytes:67108864,
  description:'A native harness receives explicit Berry Tool access through the packaged UI, reads its captured interface and a controlled file through scoped MCP, and recalls the result after restart without repeating the effect.',
  async run(context) {
    const input=context.input as {nativeHome?:string}
    const desktop=await DesktopDriver.open(context,{credentials:[],...(input.nativeHome ? {nativeHome:input.nativeHome} : {})})
    await desktop.run('evals/journeys/harness-workflows.ts',{...context.input,resourceOnly:true})
  },
  graders:[{id:'native-resource',version:'1',required:true,async assess(evidence) {
    const opening=await evidence.json<{documentPreserved:boolean;idle:boolean;timings:{readyMs:number}[]}>('desktop/opening-latency')
    const result=await evidence.json<{nativePrompts:number;resourceCalls:number;grantReviewed:boolean;originalInput:boolean;recalled:boolean;idle:boolean}>('desktop/resource-result')
    const feed=await evidence.json<{rows:unknown[];windows:number}>('desktop/conversation-feed')
    return {status:opening.documentPreserved && opening.idle && opening.timings.length===2 && opening.timings.every(item=>item.readyMs>=0 && item.readyMs<5000)
      && result.nativePrompts===4 && result.resourceCalls===1 && result.grantReviewed && result.originalInput && result.recalled && result.idle && feed.rows.length>0 && feed.windows>0 ? 'pass' : 'fail',
      explanation:'Packaged UI permission review, exact native MCP resource invocation, preserved document, idle UI and same-instance recall. Provider OAuth is qualified separately by controlled protocol witnesses.',
      evidence:['desktop/selection','desktop/opening-latency','desktop/resource-result','desktop/conversation-feed','desktop/history.bundle']}
  }}],
})
