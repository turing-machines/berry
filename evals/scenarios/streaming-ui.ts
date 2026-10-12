import {parseLog} from '../../utils/log.ts'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'streaming-ui',version:'2',boundary:'desktop',modelMode:'controlled',
  timeoutMs:120000,evidenceBytes:33554432,
  description:'One native generation streams a catalog form before completion, admits one publication and one domain action, and preserves its history on reload.',
  async run(context){
    const desktop=await DesktopDriver.open(context,{credentials:[]})
    await desktop.run('evals/journeys/streaming-ui.ts')
  },
  graders:[{id:'streaming-ui',version:'2',required:true,async assess(evidence){
    const result=await evidence.json<{modelCalls:number;publicationCalls:number;publications:number;effects:number;errors:string[];stablePreview:boolean;stableMessage:boolean}>('desktop/result')
    const records=new TextDecoder().decode(await evidence.bytes('desktop/logs/desktop.jsonl')).trimEnd().split('\n').map(parseLog)
    const phases=records.filter(record=>record?.name==='ui.response').map(record=>record!.attributes.phase)
    return {status:phases.includes('preview') && phases.includes('published') && result.modelCalls===1 && result.publicationCalls===0 && result.publications===1 && result.effects===1
      && result.stablePreview && result.stableMessage && !result.errors.length?'pass':'fail',
      explanation:'The first card and later fields render during one generation in the same inert preview. Completion admits one source; submission and reload start no inference or duplicate effect.',
      evidence:['desktop/result','desktop/stream-continuity','desktop/prose-before-projection.png','desktop/first-card.png','desktop/streamed-fields.png','desktop/submitted.png','desktop/streaming-history.bundle','desktop/logs/desktop.jsonl']}
  }}],
})
