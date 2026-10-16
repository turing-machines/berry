import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import {randomBytes} from 'node:crypto'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {accountService} from '../fixtures/account-service.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {HostComponents} from '../../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {discoverRuntimes, inspectRuntime} from '../../adapters/discovery/executables.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {presentationAnswer, presentationBefore, presentationAfter, presentationTerminal} from '../../tests/fixtures/consumer-presentation.ts'
import {activityCommand} from '../../tests/fixtures/activity-presentation.ts'

export default scenario({id: 'acp-conversation', version: '19', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 300000,
  evidenceBytes: 134217728,
  description: 'Packaged Conversation renders a real process ACP session, native once permission, retained draft and an interrupted turn that continues its native session by itself. Independent controlled peer; no external harness or inference quality claim.',
  async run(context) {
    let stage = 0
    const mark = (name: string) => context.evidence.json('setup/' + ++stage, {stage: name})
    const desktop = await DesktopDriver.open(context, {credentials: []}), clock = new SystemClock()
    await mark('desktop-ready')
    const home = join(context.directory, 'native-profile'), script = join(context.directory, 'controlled-acp.mjs')
    await mkdir(home)
    await writeFile(join(home, 'settings-layout'), '')
    await writeFile(join(home, 'rendering.json'), JSON.stringify({answer: presentationAnswer, before: presentationBefore, after: presentationAfter, terminal: presentationTerminal, command: activityCommand}))
    await writeFile(join(context.workspace,'acp-note.txt'),'First\r\nSecond 🍓\r\nThird\r\n')
    await writeFile(join(home,'require-login'),'true');await writeFile(join(home,'terminal-login'),'true')
    await writeFile(script, await readFile('tests/fixtures/acp-peer.mjs', 'utf8'))
    const scope = {platform: process.platform, paths: [dirname(process.execPath)], workspace: context.workspace}
    const profiles = [{id: 'controlled', title: 'Independent ACP peer', commands: {[process.platform]: [basename(process.execPath)]}, args: [script]}]
    const discovered = await discoverRuntimes(profiles, scope, context.signal)
    const runtime = await inspectRuntime(discovered.candidates[0]!, scope, profiles, context.signal)
    const permissions = ['acp.session', 'machine.catalog.read', 'computer.read_text', 'machine.call.read', 'machine.call.send', 'machine.call.cancel', 'machine.user.request', 'machine.user.terminal', 'machine.ui.unpublish', 'machine.ui.publish', 'machine.instance.send', 'machine.instance.read', 'machine.instance.state.read', 'machine.instance.state.write']
    const declaration = join(context.workspace, 'assembly.yaml')
    await writeFile(declaration, stringify({packages: {"berry/vault": {version: "1"}, "berry/local-computer": {version: "3"}, "berry/acp": {version: "2", dependencies: {computer: 'computer'}, config: {runtime, cwd: context.workspace, home, session: {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}, timeouts: {setup: 60, work: 60, human: 60}}}}, entry: null, permissions,
      capabilities: [...permissions, "machine.ui.call", "machine.user.respond"],
      limits: {calls: 256, steps: 2048, concurrency: 4, timeout: 180000}}))
    const bytes = await buildAssembly(declaration), peer = await accountService(), password = 'controlled-acp-password'
    await mark('assembly-built')
    Object.assign(peer.state, {registered: true, verified: true, password, name: 'ACP evaluator'})
    context.defer('account-peer', () => peer.close())
    let storage = new MemoryStore()
    // Keep native cleanup/runtime prerequisites, without inheriting credentials.
    const environment = Object.fromEntries(['PATH','SystemRoot','TEMP','TMP'].flatMap(name=>process.env[name] ? [[name,process.env[name]!]] : []))
    const open = async () => {
      const components = await new HostComponents({workspace: context.workspace, environment, state: join(context.directory, 'machine.sqlite')},
        undefined, assemblyConfiguration(bytes), undefined, undefined, undefined, context.log).open()
      try {return {components, ...await openAssembly(storage, bytes, components, {}, fetch, components.code, undefined, undefined, undefined, context.log)}}
      catch (error) {await components.close(); throw error}
    }
    let owner = await open()
    await mark('machine-opened')
    context.defer('components', async () => {await owner.components.close(); await owner.machine.close()})
    context.collect('fixture-history', async () => {await context.evidence.save('fixture-history.bundle', await owner.machine.export(), 'application/json')})
    const initialAccount = owner.components.channels(owner.machine).find(channel => channel.name === 'account')!
    const initial = await initialAccount.read(context.signal) as {server: {version: number}}
    await initialAccount.send({action: 'select-server', origin: peer.origin, version: initial.server.version}, context.signal)
    await mark('account-server-selected')
    await owner.components.close()
    const records = await Array.fromAsync(storage.read())
    await owner.machine.close()
    storage = new MemoryStore(records); owner = await open()
    await mark('machine-reopened')
    const {machine, components} = owner, channels = components.channels(machine)
    const root = await machine.prepare(packageBundle(buildComposition([{path:'conversation.md',content:(await readFile('bundles/acp/conversation.md','utf8')).replace('tools:\n',"tools:\n  - computer.read_text\n")},
      {path:'a2ui_input.md',content:await readFile('bundles/acp/a2ui_input.md','utf8')}],
      'conversation',['a2ui_input'],['acp.session',...permissions]),{name:'test/acp-conversation',version:'1'},
      {conversation:{title:'Harness conversation',description:'Independent controlled ACP peer',entry:'conversation'}}),permissions,{'acp.session':'acp.session'})
    await machine.selectInstallation('acp-conversation',0,root)
    await mark('conversation-prepared')
    const account = channels.find(channel => channel.name === 'account')!
    assert.equal((await account.send({action: 'signin', email: peer.email, password}, context.signal) as {phase: string}).phase, 'connected')
    await mark('account-connected')
    const token = randomBytes(32).toString('hex'), host = new Host(machine, {token, clientOrigin: desktop.origin,
      limits: {calls: 256, steps: 2048, concurrency: 4, timeout: 180000}}, clock, channels, undefined, undefined, context.log)
    context.defer('host', () => host.close())
    context.collect('native', async () => {
      const trace = (await readFile(join(home, 'native.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      await context.evidence.json('native-trace', trace)
    })
    await desktop.run('evals/journeys/acp-conversation.ts', {}, {url: await host.listen(), token, sameHost:true})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'native-continuity', version: '8', required: true, async assess(evidence) {
    const result = await evidence.json<{sameInstance: boolean; restoredDraft: boolean; continued: boolean; form: boolean; catalogUI: boolean; a2ui: boolean; largePermission: boolean; activity: boolean; liveMedia: boolean}>('desktop/result')
    const trace = await evidence.json<{type: string; text?: string; native?: string; result?: unknown; outcome?: {outcome: string; optionId: string}}[]>('native-trace')
    const prompts = trace.filter(event => event.type === 'prompt'), decisions = trace.filter(event => event.type === 'permission')
    const recovery = await evidence.json<{sameNativeSession: boolean; restoredDraft: boolean; retained: string; instances: string[]}>('desktop/recovery')
    const continuation = 'Your previous turn was interrupted before it finished. Continue the task from where you stopped. Check what was already done and do not repeat completed steps.'
    return {status: result.sameInstance && result.restoredDraft && result.continued && result.form && result.catalogUI && result.a2ui && result.largePermission && result.activity && result.liveMedia
      && recovery.sameNativeSession && recovery.restoredDraft && isDeepStrictEqual(recovery.instances, [recovery.retained])
      && JSON.stringify(prompts.map(event => event.text)) === JSON.stringify(['First', 'rich', 'media', 'permission', 'Third', 'form', 'file-edit', 'terminal-tail', 'berry-tool', 'berry-ui', 'Submitted in desktop', 'berry-a2ui', 'Submitted by A2UI', 'permission-large', 'loss', continuation, 'Next task'])
      && trace.some(event=>event.type==='mcp-result' && (event.result as {isError?:boolean})?.isError===false)
      && trace.some(event=>event.type==='file-write' && isDeepStrictEqual(event.result,{}))
      && trace.some(event=>event.type==='terminal-output' && isDeepStrictEqual(event.result,{output:'🍓Z',truncated:true,exitStatus:{exitCode:0}}))
      && new Set(prompts.map(event => event.native)).size === 1
      && trace.filter(event=>event.type==='terminal-login').length===1
      && trace.filter(event=>event.type==='authenticate').length===0
      && trace.filter(event=>event.type==='elicitation').length===1
      && isDeepStrictEqual(trace.find(event=>event.type==='elicitation')?.result,{action:'accept',content:{count:2,enabled:false,style:'brief',title:'Reviewed in desktop',tags:['code']}})
      && decisions.length === 2 && decisions.every(item=>item.outcome?.optionId === 'no') ? 'pass' : 'fail',
    explanation: 'Packaged Windows renderer to an isolated machine and independently implemented ACP process on the runner host. Retained original session, explicit once rejection, a reviewed form, and a lost process whose turn continues the same native session with one new prompt, its draft retained across reload. The exact native prompt sequence excludes replay of uncertain work. Real harnesses remain separate.',
    evidence: ['desktop/result', 'desktop/recovery', 'desktop/history.bundle', 'native-trace', 'desktop/permission.png', 'desktop/form.png', 'desktop/catalog-ui.png', 'desktop/a2ui.png', 'desktop/large-permission.png', 'desktop/after.png']}
  }}],
})
