import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'selection-comment', version:'9', boundary:'desktop', modelMode:'controlled', timeoutMs:300000, evidenceBytes:134217728,
  description:'Packaged Windows client: an area of the served preview and text of a workspace file are commented on through one dialog and sent as ordinary user messages; cancelling sends nothing; files dropped from the workspace tree and the system join the draft.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials:[]})
    await desktop.run('evals/journeys/selection-comment.ts')
  },
  graders:[{id:'selection-comment',version:'9',required:true,async assess(evidence) {
    const result = await evidence.json<{installations:number; ratio:number; pixels:{width:number; height:number; share:number}; dropped:string[]; replied:string[]; quotes:Record<string, string>; sources:Record<string, string[]>; errors:string[]}>('desktop/result')
    return {status:result.installations === 1 && result.errors.length === 0 && result.pixels.share >= 0.99
      && Math.abs(result.pixels.width - 160 * result.ratio) <= 1 && Math.abs(result.pixels.height - 100 * result.ratio) <= 1
      && JSON.stringify(result.dropped) === JSON.stringify(['Unsent draft', 'index.html', 'notes.txt'])
      && JSON.stringify(result.replied) === JSON.stringify(['> Sample site\n\nLike this heading', 'mark.png', 'photo.png'])
      && JSON.stringify(result.quotes) === JSON.stringify({'Like this heading': 'Sample site', 'Use a larger heading': 'Sample site', 'Older reply': 'Older quote\nwith a second line\na third line\na fourth line\nand a fifth line'})
      && /^<site>\/ FragmentSelector\(xywh=\d+,\d+,160,100\)$/.test(result.sources.area?.[0] ?? '') && result.sources.area?.[1] === '<site>/ CssSelector(#swatch)'
      && JSON.stringify(result.sources.text) === JSON.stringify(['sample/program/index.html TextQuoteSelector(Sample site) TextPositionSelector(209,220) FragmentSelector(line=4,5)'])
      && JSON.stringify(result.sources.dropped) === JSON.stringify(['sample/program/index.html'])
      && JSON.stringify(result.sources.replied) === JSON.stringify(['<site>/ CssSelector(body > h1)>TextQuoteSelector(Sample site)', '<site>/mark.png', 'sample/photo.png'])
      && JSON.stringify(result.sources.chat) === JSON.stringify(['<message>']) ? 'pass' : 'fail',
      explanation:'A 160 by 100 area dragged over the preview\'s block is sent with its comment as one user message whose PNG has the area\'s size at the display\'s scale and, decoded with its color profile, the block\'s color only. Text dragged in a workspace file opens the same dialog; for text and areas alike its field holds the focus as the dialog appears, the text stays highlighted, Ctrl+C with nothing marked in the field copies it, and the message quotes the text above the comment. The compact dialog adjoins the selection\'s frame below it, or above it once a growing comment leaves no room below, sharing the frame\'s border with square corners on that side. An area released while the window is minimized still opens the dialog. Cancel, Escape and clicking away clear the selection and send nothing; the composer draft stays. A file dragged from the workspace tree and a file dropped from the system join that draft and are sent with it. Text and an image dragged with the system pointer out of the preview\'s cross-origin page, and an image dragged out of the file viewer, become the draft\'s reply chip and attachments with the served bytes; the message carries the quote as its leading block quote, and the feed shows every quoted message, old ones included, as a muted quote bubble, its reply arrow beside the last shown line, that the reply bubble overlaps, as the composer overlaps a drafted one. A long quote is clamped and opens to its whole text and closes again; opened in the composer, it scrolls inside its bubble and the field stays in view. Every sent message that quotes, frames or attaches something whose source is known carries one W3C Web Annotation for the agent, as an A2A data part kept in History: the area by its page rectangle and the element there, the file text by its quote, position and lines, the dropped file and pictures by their paths and addresses, the page text by its element and quote, a quoted message by its identity; the feed and the composer show none of it.',
      evidence:['desktop/result','desktop/area-selection.png','desktop/area-dialog.png','desktop/area-dialog-above.png','desktop/area-message.png','desktop/text-dialog.png','desktop/text-comment.png',
        'desktop/cancelled.png','desktop/chat.png','desktop/drop-zone.png','desktop/drop-draft.png','desktop/drop-message.png','desktop/reply-chip.png','desktop/reply-chip-narrow.png','desktop/reply-feed.png','desktop/reply-feed-narrow.png','desktop/reply-long.png','desktop/reply-long-open.png','desktop/reply-long-draft.png','desktop/annotated-feed.png','desktop/drop-events','desktop/windows','desktop/selection-comment-history.bundle']}
  }}],
})
