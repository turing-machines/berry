import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'feed-showcase',version:'1',boundary:'desktop',modelMode:'controlled',timeoutMs:240000,evidenceBytes:33554432,
  description:'Synthetic native feed: SVG/media, card wheel scrolling, durable virtual form state, overlays, UTF-8 HTML and A2UI.',
  async run(context){const desktop=await DesktopDriver.open(context,{credentials:[]});await desktop.run('evals/journeys/feed-showcase.ts')},
  graders:[{id:'feed-showcase',version:'1',required:true,async assess(evidence){
    const result=await evidence.json<Record<string,unknown>>('desktop/result')
    return {status:['svg','video','cardScroll','draft','reload','overlays','html','a2ui'].every(key=>result[key]===true)?'pass':'fail',
      explanation:'Real packaged controls and precision gestures preserve content and draft state without new inference or publication changes.',
      evidence:['desktop/result','desktop/svg-gallery.png','desktop/image-card.png','desktop/retained-form.png','desktop/html.png','desktop/showcase.bundle']}
  }}],
})
