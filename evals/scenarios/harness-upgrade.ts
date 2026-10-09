import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {prepareDesktop} from '../windows/platform.ts'

export default scenario({id:'harness-upgrade',version:'1',boundary:'desktop',modelMode:'live',timeoutMs:540000,evidenceBytes:134217728,
  description:'A real borrowed harness conversation survives a pinned predecessor/candidate desktop upgrade with its exact preparation, account, draft and native context. No uncertain turn is repeated.',
  async run(context) {
    if (!context.desktop || typeof context.input.previous!=='string' || typeof context.input.previousIdentity!=='string')
      throw new Error('Choose the exact completed predecessor and its manifest digest')
    const previous=await prepareDesktop(process.cwd(),context.input.previous,context.desktop.node,join(process.cwd(),'clients/app/node_modules'))
    if (previous.identity!==context.input.previousIdentity) throw new Error('The predecessor changed')
    await context.evidence.json('artifacts',{previous:previous.identity,candidate:context.desktop.identity})
    const nativeHome=typeof context.input.nativeHome==='string' ? context.input.nativeHome : undefined
    const desktop=await DesktopDriver.open(context,{credentials:[],previous,...(nativeHome ? {nativeHome} : {})})
    await desktop.run('evals/journeys/harness-upgrade.ts',context.input)
  },
  graders:[{id:'retained-native-upgrade',version:'1',required:true,async assess(evidence){
    const result=await evidence.json<{preparationRetained:boolean;historyRetained:boolean;draftRetained:boolean;accountRetained:boolean;marker:string;replies:string[]}>('desktop/result')
    return {status:result.preparationRetained && result.historyRetained && result.draftRetained && result.accountRetained
      && result.replies.length===2 && result.replies.every(reply=>reply.includes(result.marker)) ? 'pass' : 'fail',
      explanation:'The candidate preserves the old accepted native conversation and resumes its context. Does not claim native CLI binary updates, history import or automatic migration to a newer conversation program.',
      evidence:['artifacts','desktop/before','desktop/after','desktop/result','desktop/history.bundle']}
  }}],
})
