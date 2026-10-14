import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
export default scenario({id:'gen-ui-actions',version:'1',boundary:'desktop',modelMode:'controlled',timeoutMs:240000,evidenceBytes:67108864,
  description:'Original long-choice question after a real Native source update: wrap, selection, keyboard, mixed answer, lost acknowledgement, actual next work and reload.',
  async run(context){const desktop=await DesktopDriver.open(context,{credentials:[]});await desktop.run('evals/journeys/gen-ui-actions.ts')},
  graders:[{id:'gen-ui-actions',version:'1',required:true,async assess(evidence){
    const r=await evidence.json<{layouts:number;keyboard:boolean;answers:number;effects:number;lostAcknowledgement:boolean;errors:string[]}>('desktop/result')
    return{status:r.layouts===4 && r.keyboard && r.answers===1 && r.effects===1 && r.lostAcknowledgement && !r.errors.length?'pass':'fail',
      explanation:'Real packaged UI and native continuation; only inference and next external work are controlled.',evidence:['desktop/result','desktop/layouts','desktop/continued.png']}
  }}],
})
