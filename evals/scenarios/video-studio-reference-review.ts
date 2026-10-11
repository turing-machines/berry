import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {validateInput} from '../journeys/video-studio-reference-live.ts'
import type {ReviewTrial} from '../journeys/video-studio-reference-review.ts'
export default scenario({id:'video-studio-reference-review',version:'1',boundary:'desktop',modelMode:'live',timeoutMs:600000,evidenceBytes:1073741824,assessmentTimeoutMs:120000,
  description:'Restore an exact retained film through the conversation, exercise both versions and retain final playback after restart without generating media.',
  async run(context){const input=context.input as ReviewTrial;validateInput(input)
    const desktop=await DesktopDriver.open(context,{credentials:[],observerCredentials:['OPENROUTER_API_KEY','GEMINI_API_KEY'],assembly:{path:'assemblies/assistant/machine.yaml',budgetUSD:input.budgetUSD}})
    await desktop.run('evals/journeys/video-studio-reference-review.ts',input)},
  graders:[trajectoryGrader('desktop/history.bundle'),{id:'retained-film-review',version:'1',required:true,async assess(evidence){
    const r=await evidence.json<{versions:number;seconds:number;position:number;restoredWithoutGeneration:boolean;mediaGenerations:number}>('desktop/result')
    return {status:r.versions>=2&&r.seconds>0&&r.position===12&&r.restoredWithoutGeneration&&r.mediaGenerations===0?'pass':'fail',
      explanation:'The exact retained project is restored through its original agent Tool. Both film versions play and the final version and playback position survive restart without media generation. Earlier production trials retain their separate outcomes; this is not an artistic quality grade.',
      evidence:['desktop/result','desktop/original-project','desktop/original/history.bundle','desktop/history.bundle','desktop/restored.png','desktop/usage']}
  }}]})
