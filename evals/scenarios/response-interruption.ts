import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'response-interruption',version:'1',boundary:'desktop',modelMode:'controlled',
  timeoutMs:240000,evidenceBytes:67108864,
  description:'Packaged desktop Stop response preserves admitted background work, the visible partial answer and the edited draft through reload, then renders one completion.',
  async run(context){const desktop=await DesktopDriver.open(context,{credentials:[]});await desktop.run('evals/journeys/response-interruption.ts')},
  graders:[{id:'response-lifetime',version:'1',required:true,async assess(evidence){
    const result=await evidence.json<Record<string,unknown>>('desktop/result')
    return{status:['responseStopped','backgroundPreserved','draftRestored','partialTextRestored','sameExecution'].every(key=>result[key]===true)
      &&result.backgroundCalls===1&&result.completionCount===1&&Array.isArray(result.errors)&&result.errors.length===0?'pass':'fail',
      explanation:'Actual packaged UI, HTTP interruption and retained History with controlled program/IO; paid model behavior is qualified separately.',
      evidence:['desktop/result','desktop/stopped.png','desktop/finished.png','desktop/interruption-history.bundle']}
  }}],
})
