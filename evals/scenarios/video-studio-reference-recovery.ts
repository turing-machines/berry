import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {validateInput} from '../journeys/video-studio-reference-live.ts'
import type {RecoveryTrial} from '../journeys/video-studio-reference-recovery.ts'
export default scenario({id:'video-studio-reference-recovery',version:'2',boundary:'desktop',modelMode:'live',timeoutMs:1200000,evidenceBytes:1073741824,assessmentTimeoutMs:120000,
  description:'Recover explicitly pinned original media after a verified pre-dispatch spending refusal; restore through the agent, revise only the requested scene, play and restore the final edit without regenerating the film.',
  async run(context){const input=context.input as RecoveryTrial;validateInput(input)
    const desktop=await DesktopDriver.open(context,{credentials:[],observerCredentials:['OPENROUTER_API_KEY','GEMINI_API_KEY'],assembly:{path:'assemblies/assistant/machine.yaml',budgetUSD:input.budgetUSD}})
    await desktop.run('evals/journeys/video-studio-reference-recovery.ts',input)},
  graders:[trajectoryGrader('desktop/history.bundle'),{id:'retained-film-recovery',version:'1',required:true,async assess(evidence){
    const r=await evidence.json<{originalShots:number;unchangedShots:number;originalMusic:boolean;revisions:number;fullProductions:number;seconds:number;requestedSeconds:number;restoredWithoutGeneration:boolean;statusWhilePending:boolean}>('desktop/result')
    return {status:r.originalShots>0&&r.unchangedShots===r.originalShots-1&&r.originalMusic&&r.revisions===1&&r.fullProductions===0&&r.seconds===r.requestedSeconds&&r.restoredWithoutGeneration&&r.statusWhilePending?'pass':'fail',
      explanation:'Original failed history remains intact. The exact pre-dispatch refusal permits the explicitly recorded recovery; ordinary Content admission and restore_project retain prior media. One scene was revised and the final edit survived restart. This is a recovery witness, not a passing regrade of the original $9 trial or an artistic-similarity grade.',
      evidence:['desktop/result','desktop/recovery','desktop/original/history.bundle','desktop/history.bundle','desktop/project','desktop/film.mp4','desktop/usage']}
  }}]})
