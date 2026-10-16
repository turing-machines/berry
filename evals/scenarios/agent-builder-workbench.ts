import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'agent-builder-workbench', version:'2', boundary:'desktop', modelMode:'controlled', timeoutMs:240000, evidenceBytes:134217728,
  description:'Packaged Windows Builder side panel: one compact tab workspace for the served result and the workspace files, which follow the disk, with resizable and foldable files, frontmatter and media.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials:[]})
    await desktop.run('evals/journeys/agent-builder-workbench.ts')
  },
  graders:[{id:'workbench',version:'2',required:true,async assess(evidence) {
    const result = await evidence.json<{installations:number; errors:string[]}>('desktop/result')
    return {status:result.installations === 1 && result.errors.length === 0 ? 'pass' : 'fail',
      explanation:'The real Computer writes the page the Code tab reads with highlighting. Without any refresh control, files written meanwhile appear in the tree and an open file follows its changes. The dock and file splitters move by exactly the dragged distance; the tree folds away and returns. The served site and several files are tabs of one strip: agent frontmatter in the app colors, an image, a video and an audio file in the attachment players. The site tab is selected again once the work finishes, the file tabs stay, and the narrow layout shows the list or the selected tab.',
      evidence:['desktop/result','desktop/code.png','desktop/frontmatter.png','desktop/image.png','desktop/video.png','desktop/tabs.png','desktop/collapsed.png',
        'desktop/preview.png','desktop/narrow.png','desktop/narrow-files.png','desktop/workbench-history.bundle']}
  }}],
})
