import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id:'taskbar-attention', version:'1', boundary:'desktop', modelMode:'controlled', timeoutMs:240000, evidenceBytes:134217728,
  description:'Packaged Windows taskbar: an open agent that finishes while another is in view shows a compact dot on its own button until it is looked at; what was seen survives a reload. The agent and account menus are one compact anchored menu.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials:[]})
    await desktop.run('evals/journeys/taskbar-attention.ts')
  },
  graders:[{id:'attention',version:'1',required:true,async assess(evidence) {
    const result = await evidence.json<{labels:string[]; menu:{width:number; height:number}; errors:string[]}>('desktop/result')
    return {status:result.errors.length === 0 && result.menu.width <= 280
      && !['Share agent link', 'Interface', 'Choose interface'].some(label => result.labels.includes(label)) ? 'pass' : 'fail',
      explanation:'Two conversations are open. While one works and the person looks at the other, neither button has a dot; once it finishes, its button alone carries a compact dot described as Finished. A reload, which opens Home, keeps that unseen dot; opening the conversation clears it for good, also across a reload. Home, an open agent too, carries its own. The agent menu lists no sharing, interface or component entries and stays a compact anchored list at desktop and phone widths; the account menu is the same component.',
      evidence:['desktop/result','desktop/running.png','desktop/attention.png','desktop/attention-narrow.png','desktop/attention-home.png','desktop/agent-menu.png','desktop/account-menu.png',
        'desktop/agent-menu-narrow.png','desktop/attention-history.bundle']}
  }}],
})
