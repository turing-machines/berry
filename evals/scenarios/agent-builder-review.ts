import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'agent-builder-review', version:'1', boundary:'desktop', modelMode:'controlled', timeoutMs:240000, evidenceBytes:134217728,
  description:'Packaged Windows Builder review: candidate evidence, retained documents across agent switching, explicit permission changes and conversation feedback.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials:[]})
    await desktop.run('evals/journeys/agent-builder-review.ts')
  },
  graders:[{id:'review',version:'1',required:true,async assess(evidence) {
    const result = await evidence.json<{feedback:number; installations:number; errors:string[]}>('desktop/result')
    return {status:result.feedback === 1 && result.installations === 1 && result.errors.length === 0 ? 'pass' : 'fail',
      explanation:'Two exact candidates are independently executed. Failure/pass evidence remains distinct; switching agents preserves the original document and selected version, explicit permission changes apply to new conversations, and feedback/reload do not repeat installation.',
      evidence:['desktop/result','desktop/working-candidate.png','desktop/failed-candidate.png','desktop/verified-candidate.png','desktop/narrow.png','desktop/review-history.bundle']}
  }}],
})
