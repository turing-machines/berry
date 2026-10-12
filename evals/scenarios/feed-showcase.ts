import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {parseLog} from '../../utils/log.ts'

export default scenario({id:'feed-showcase',version:'1',boundary:'desktop',modelMode:'controlled',timeoutMs:240000,evidenceBytes:33554432,
  description:'Synthetic native feed: SVG/media, card wheel scrolling, durable virtual form state, overlays, UTF-8 HTML and A2UI.',
  async run(context){const desktop=await DesktopDriver.open(context,{credentials:[]});await desktop.run('evals/journeys/feed-showcase.ts')},
  graders:[{id:'feed-showcase',version:'1',required:true,async assess(evidence){
    const result=await evidence.json<Record<string,unknown>>('desktop/result')
    const records=new TextDecoder().decode(await evidence.bytes('desktop/logs/desktop.jsonl')).trimEnd().split('\n').map(parseLog)
    const layouts=records.filter(record=>record?.name==='client.layout' && record.attributes.reason==='resize-observer-loop')
    const unknown=records.filter(record=>record?.name==='client.failure' && record.attributes.errorType==='UnknownError')
    const browserErrors=result.browserErrors as string[]
    const classified=unknown.length===0 && (!browserErrors.length || layouts.length>0)
    return {status:classified && ['svg','video','cardScroll','cardRevisit','draft','reload','overlays','html','a2ui'].every(key=>result[key]===true)?'pass':'fail',
      explanation:'Real packaged controls and precision gestures preserve content and draft state without new inference or publication changes.',
      evidence:['desktop/result','desktop/card-revisit','desktop/svg-gallery.png','desktop/image-card.png','desktop/retained-form.png','desktop/html.png','desktop/showcase.bundle','desktop/logs/desktop.jsonl']}
  }}],
})
