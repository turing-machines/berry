import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import type {IconCentring} from '../journeys/icon-centering.ts'

export default scenario({id:'icon-centering', version:'1', boundary:'desktop', modelMode:'controlled', timeoutMs:300000, evidenceBytes:134217728,
  description:'Packaged Windows client: the drawn glyph of every measured icon lies within 1 px of the centre of its box on both axes, in the composer, its attachments, the taskbar, the dock toolbar, the comment dialog, the latest-messages button and a menu.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials:[]})
    await desktop.run('evals/journeys/icon-centering.ts')
  },
  graders:[{id:'centred',version:'1',required:true,async assess(evidence) {
    const result = await evidence.json<{icons:IconCentring[]; errors:string[]}>('desktop/result')
    const names = result.icons.map(icon => icon.name)
    return {status:result.errors.length === 0 && result.icons.length >= 14
      && ['Remove picture.png', 'Remove notes.txt', 'Latest messages', 'Send', 'Comment Send', 'Files', 'Home'].every(name => names.includes(name))
      && result.icons.every(icon => icon.contrast >= 64 && Math.abs(icon.offset.x) <= 1 && Math.abs(icon.offset.y) <= 1) ? 'pass' : 'fail',
      explanation:'One screenshot per state locates each icon\'s ink: the pixels of its square box that differ from the box\'s most frequent color by over a third of the strongest difference. An icon that is a control\'s whole face is centred on the control, one above a label on the control horizontally and on its box vertically, and one beside a label on its own box: the composer\'s attach, send and stop buttons, the remove buttons of a picture and a file in the draft, the Home taskbar entry, the dock toolbar\'s Files and area-comment buttons, the comment dialog\'s Send and Cancel, the latest-messages button and the agent menu\'s first entries.',
      evidence:['desktop/result','desktop/composer.png','desktop/toolbar.png','desktop/comment.png','desktop/latest.png','desktop/menu.png','desktop/icon-centering-history.bundle']}
  }}],
})
