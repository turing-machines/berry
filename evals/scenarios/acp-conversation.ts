import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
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

export default scenario({id: 'acp-conversation', version: '2', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 300000,
  evidenceBytes: 134217728,
  description: 'Packaged Conversation renders a real process ACP session, native once permission, retained draft and uncertain-turn refusal. Independent controlled peer; no external harness or inference quality claim.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []}), clock = new SystemClock()
    const bin = join(context.directory, 'bin'), home = join(context.directory, 'native-profile')
    await mkdir(bin); await mkdir(home)
    await writeFile(join(bin, 'controlled-acp'), '#!' + process.execPath + '\n'
      + await readFile('tests/fixtures/acp-peer.mjs', 'utf8'), {mode: 0o700})
    const scope = {platform: process.platform, paths: [bin], workspace: context.workspace}
    const profiles = [{id: 'controlled', title: 'Independent ACP peer', commands: {[process.platform]: ['controlled-acp']}, args: []}]
    const discovered = await discoverRuntimes(profiles, scope, context.signal)
    const runtime = await inspectRuntime(discovered.candidates[0]!, scope, profiles, context.signal)
    const permissions = ['acp.session', 'read_call', 'send_call', 'cancel_call', 'request_user_input']
    const declaration = join(context.workspace, 'assembly.yaml')
    await writeFile(declaration, stringify({packages: [{package: 'berry/vault@1'}, {package: 'berry/local-computer@2'},
      {package: 'berry/acp@1', dependencies: {computer: 'computer'}, config: {runtime, cwd: context.workspace, home, seconds: 60}},
      {package: 'berry/acp-conversation@1'}], entry: null, permissions,
      capabilities: [...permissions, 'ui_action', 'submit_user_input'],
      limits: {calls: 256, steps: 2048, concurrency: 4, timeout: 180000}}))
    const bytes = await buildAssembly(declaration), peer = await accountService(), password = 'controlled-acp-password'
    Object.assign(peer.state, {registered: true, verified: true, password, name: 'ACP evaluator'})
    context.defer('account-peer', () => peer.close())
    let storage = new MemoryStore()
    const open = async () => {
      const components = await new HostComponents({workspace: context.workspace, environment: {}, state: join(context.directory, 'machine.sqlite')},
        undefined, assemblyConfiguration(bytes)).open()
      try {return {components, ...await openAssembly(storage, bytes, components, {}, fetch, components.code)}}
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
    const account = channels.find(channel => channel.name === 'account')!
    assert.equal((await account.send({action: 'signin', email: peer.email, password}, context.signal) as {phase: string}).phase, 'connected')
    const token = randomBytes(32).toString('hex'), host = new Host(machine, {token, clientOrigin: desktop.origin,
      limits: {calls: 256, steps: 2048, concurrency: 4, timeout: 180000}}, clock, channels)
    context.defer('host', () => host.close())
    context.collect('native', async () => {
      const trace = (await readFile(join(home, 'native.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      await context.evidence.json('native-trace', trace)
    })
    await desktop.run('evals/journeys/acp-conversation.ts', {}, {url: await host.listen(), token})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'native-continuity', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{sameInstance: boolean; restoredDraft: boolean; blocked: boolean}>('desktop/result')
    const trace = await evidence.json<{type: string; text?: string; native?: string; outcome?: {outcome: string; optionId: string}}[]>('native-trace')
    const prompts = trace.filter(event => event.type === 'prompt'), decisions = trace.filter(event => event.type === 'permission')
    return {status: result.sameInstance && result.restoredDraft && result.blocked
      && JSON.stringify(prompts.map(event => event.text)) === JSON.stringify(['First', 'permission', 'Third', 'loss'])
      && new Set(prompts.map(event => event.native)).size === 1
      && decisions.length === 1 && decisions[0]!.outcome?.optionId === 'no' ? 'pass' : 'fail',
    explanation: 'Packaged Windows renderer to isolated Linux machine and independently implemented ACP process. One native session, explicit once rejection, and no dispatch after uncertain loss. Real harnesses and native Windows ACP execution remain separate.',
    evidence: ['desktop/result', 'desktop/history.bundle', 'native-trace', 'desktop/permission.png', 'desktop/after.png']}
  }}],
})
