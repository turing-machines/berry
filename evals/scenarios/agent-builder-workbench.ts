import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'agent-builder-workbench', version:'1', boundary:'desktop', modelMode:'controlled', timeoutMs:240000, evidenceBytes:134217728,
  description:'Packaged Windows Builder side panel: the workspace as Code with highlighted files, and the served result as Preview.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials:[]})
    await desktop.run('evals/journeys/agent-builder-workbench.ts')
  },
  graders:[{id:'workbench',version:'1',required:true,async assess(evidence) {
    const result = await evidence.json<{installations:number; errors:string[]}>('desktop/result')
    return {status:result.installations === 1 && result.errors.length === 0 ? 'pass' : 'fail',
      explanation:'The real Computer writes the page the Code tab reads with highlighting; the served candidate attached to the conversation opens as Preview once the work finishes, Code keeps its open file, and the narrow layout returns to the file list.',
      evidence:['desktop/result','desktop/code.png','desktop/preview.png','desktop/narrow.png','desktop/workbench-history.bundle']}
  }}],
})
