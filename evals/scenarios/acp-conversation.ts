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

export default scenario({id: 'acp-conversation', version: '13', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 300000,
  evidenceBytes: 134217728,
  description: 'Packaged Conversation renders a real process ACP session, native once permission, retained draft and uncertain-turn refusal. Independent controlled peer; no external harness or inference quality claim.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []}), clock = new SystemClock()
    const home = join(context.directory, 'native-profile'), script = join(context.directory, 'controlled-acp.mjs')
    await mkdir(home)
    await writeFile(join(context.workspace,'acp-note.txt'),'First\r\nSecond 🍓\r\nThird\r\n')
    await writeFile(join(home,'require-login'),'true');await writeFile(join(home,'terminal-login'),'true')
    await writeFile(script, await readFile('tests/fixtures/acp-peer.mjs', 'utf8'))
    const scope = {platform: process.platform, paths: [dirname(process.execPath)], workspace: context.workspace}
    const profiles = [{id: 'controlled', title: 'Independent ACP peer', commands: {[process.platform]: [basename(process.execPath)]}, args: [script]}]
    const discovered = await discoverRuntimes(profiles, scope, context.signal)
    const runtime = await inspectRuntime(discovered.candidates[0]!, scope, profiles, context.signal)
    const permissions = ['acp.delegate', 'read_text_file', 'read_call', 'send_call', 'cancel_call', 'request_user_input', 'request_user_interaction', 'request_user_terminal', 'unpublish_ui', 'show_ui', 'send_instance_input', 'get_instance_context', 'get_instance_state', 'set_instance_state']
    const declaration = join(context.workspace, 'assembly.yaml')
    await writeFile(declaration, stringify({packages: {"berry/vault": {version: "1"}, "berry/local-computer": {version: "2"}, "berry/acp": {version: "1", dependencies: {computer: 'computer'}, config: {runtime, cwd: context.workspace, home, timeouts: {setup: 60, work: 60, human: 60}}}}, entry: null, permissions,
      capabilities: [...permissions, 'ui_action', 'submit_user_input', 'submit_user_interaction'],
      limits: {calls: 256, steps: 2048, concurrency: 4, timeout: 180000}}))
    const bytes = await buildAssembly(declaration), peer = await accountService(), password = 'controlled-acp-password'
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
    context.defer('components', async () => {await owner.components.close(); await owner.machine.close()})
    const initialAccount = owner.components.channels(owner.machine).find(channel => channel.name === 'account')!
    const initial = await initialAccount.read(context.signal) as {server: {version: number}}
    await initialAccount.send({action: 'select-server', origin: peer.origin, version: initial.server.version}, context.signal)
    await owner.components.close()
    const records = await Array.fromAsync(storage.read())
    await owner.machine.close()
    storage = new MemoryStore(records); owner = await open()
    const {machine, components} = owner, channels = components.channels(machine)
    const root = await machine.prepare(packageBundle(buildComposition([{path:'conversation.md',content:(await readFile('bundles/acp/conversation.md','utf8')).replace('tools:\n','tools:\n  - read_text_file\n')},
      {path:'a2ui_input.md',content:await readFile('bundles/acp/a2ui_input.md','utf8')}],
      'conversation',['a2ui_input'],['acp.session',...permissions]),{name:'test/acp-conversation',version:'1'},
      {conversation:{title:'Harness conversation',description:'Independent controlled ACP peer',entry:'conversation'}}),permissions,{'acp.session':'acp.delegate'})
    await machine.selectInstallation('acp-conversation',0,root)
    const account = channels.find(channel => channel.name === 'account')!
    assert.equal((await account.send({action: 'signin', email: peer.email, password}, context.signal) as {phase: string}).phase, 'connected')
    const token = randomBytes(32).toString('hex'), host = new Host(machine, {token, clientOrigin: desktop.origin,
      limits: {calls: 256, steps: 2048, concurrency: 4, timeout: 180000}}, clock, channels, undefined, undefined, context.log)
    context.defer('host', () => host.close())
    context.collect('native', async () => {
      const trace = (await readFile(join(home, 'native.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      await context.evidence.json('native-trace', trace)
    })
    await desktop.run('evals/journeys/acp-conversation.ts', {}, {url: await host.listen(), token, sameHost:true})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'native-continuity', version: '7', required: true, async assess(evidence) {
    const feed=await evidence.json<{answers:unknown[];windows:number}>('desktop/conversation-feed')
    const result = await evidence.json<{sameInstance: boolean; restoredDraft: boolean; blocked: boolean; form: boolean; catalogUI: boolean; a2ui: boolean; largePermission: boolean}>('desktop/result')
    const trace = await evidence.json<{type: string; text?: string; native?: string; result?: unknown; outcome?: {outcome: string; optionId: string}}[]>('native-trace')
    const prompts = trace.filter(event => event.type === 'prompt'), decisions = trace.filter(event => event.type === 'permission')
    const recovery = await evidence.json<{explicitFreshSession: boolean; restoredDraft: boolean; retained: string; instances: string[]}>('desktop/recovery')
    return {status: feed.answers.length>=5 && feed.windows>0 && result.sameInstance && result.restoredDraft && result.blocked && result.form && result.catalogUI && result.a2ui && result.largePermission
      && recovery.explicitFreshSession && recovery.restoredDraft && isDeepStrictEqual(recovery.instances, [recovery.retained])
      && JSON.stringify(prompts.map(event => event.text)) === JSON.stringify(['First', 'permission', 'Third', 'form', 'file-edit', 'terminal-tail', 'berry-tool', 'berry-ui', 'Submitted in desktop', 'berry-a2ui', 'Submitted by A2UI', 'permission-large', 'loss', 'Fresh task'])
      && trace.some(event=>event.type==='mcp-result' && (event.result as {isError?:boolean})?.isError===false)
      && trace.some(event=>event.type==='file-write' && isDeepStrictEqual(event.result,{}))
      && trace.some(event=>event.type==='terminal-output' && isDeepStrictEqual(event.result,{output:'🍓Z',truncated:true,exitStatus:{exitCode:0}}))
      && new Set(prompts.slice(0, -1).map(event => event.native)).size === 1 && prompts.at(-1)!.native !== prompts[0]!.native
      && trace.filter(event=>event.type==='terminal-login').length===1
      && trace.filter(event=>event.type==='authenticate').length===0
      && trace.filter(event=>event.type==='elicitation').length===1
      && isDeepStrictEqual(trace.find(event=>event.type==='elicitation')?.result,{action:'accept',content:{count:2,enabled:false,style:'brief',title:'Reviewed in desktop',tags:['code']}})
      && decisions.length === 2 && decisions.every(item=>item.outcome?.optionId === 'no') ? 'pass' : 'fail',
    explanation: 'Packaged Windows renderer to an isolated machine and independently implemented ACP process on the runner host. Retained original session, explicit once rejection, a reviewed form and a fresh native session in the same Berry conversation with its draft retained. The exact native prompt sequence excludes replay of uncertain work. Real harnesses remain separate.',
    evidence: ['desktop/result', 'desktop/recovery', 'desktop/history.bundle', 'native-trace', 'desktop/permission.png', 'desktop/form.png', 'desktop/catalog-ui.png', 'desktop/a2ui.png', 'desktop/large-permission.png', 'desktop/after.png','desktop/conversation-feed']}
  }}],
})
