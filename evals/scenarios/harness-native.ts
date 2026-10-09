import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {LocalExecutableSource} from '../../adapters/discovery/locations.ts'
import {HostComponents} from '../../composition/components.ts'
import {HarnessDiscovery} from '../../composition/harnesses.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {distribution} from '../../composition/distribution.ts'
import {ComponentManager} from '../../machine/components.ts'
import {MachinePermissions} from '../../machine/permissions.ts'
import {Agents} from '../../machine/agents.ts'
import {readHarnesses, readHarnessReview} from '../../server/harnesses.ts'

export default scenario({id: 'harness-native', version: '1', boundary: 'api', modelMode: 'live', resources: ['native-harness'], timeoutMs: 360000, evidenceBytes: 67108864,
  description: 'Explicitly selected installed Codex or Claude Code uses its own native account for two finite text turns across an isolated Berry restart. No credential file is read or copied by the evaluator.',
  async run(context) {
    const {profile, executable, nativeHome} = context.input
    if (!['codex', 'claude'].includes(String(profile)) || typeof executable !== 'string' || !isAbsolute(executable)
      || typeof nativeHome !== 'string' || !isAbsolute(nativeHome)) throw new Error('Select an exact observed native executable and its authorized account home')
    const clock = new SystemClock(), declaration = join(context.workspace, 'assembly.yaml')
    await writeFile(declaration, 'packages: [{package: berry/local-computer@2}]\ncapabilities: [read_call, send_call, cancel_call, request_user_input, request_user_interaction, request_user_terminal, unpublish_ui]\nentry: null\npermissions: []\nlimits: {calls: 256, steps: 2048, concurrency: 4, timeout: 300000}\n')
    const bytes = await buildAssembly(declaration), configuration = assemblyConfiguration(bytes)
    const path = dirname(executable) + (process.platform === 'win32' ? ';' : ':') + (process.env.PATH ?? '')
    let storage = new MemoryStore()
    const open = async () => {
      const host = await new HostComponents({workspace: context.workspace, state: join(context.directory, 'machine.sqlite'), environment: {PATH: path,...Object.fromEntries(['SystemRoot','TEMP','TMP','APPDATA','LOCALAPPDATA'].flatMap(name=>process.env[name] ? [[name,process.env[name]!]] : []))}}, undefined, configuration).open()
      const {machine, assembly} = await openAssembly(storage, bytes, host, {}, fetch, host.code)
      const manager = new ComponentManager(machine.state!, distribution.types.map(type => type.package)), authority = new MachinePermissions(machine.state!)
      const discovery = new HarnessDiscovery(machine, manager, authority, clock, context.workspace, {}, async () => ({sources: [new LocalExecutableSource(context.workspace, {PATH: path}, nativeHome)], unavailable: []}))
      return {host, machine, assembly, discovery}
    }
    let owner = await open()
    const close = async () => {await owner.discovery.close(); await owner.host.close(); await owner.machine.close()}
    context.defer('machine', close)
    context.collect('history', async () => {await context.evidence.save('history.bundle', await owner.machine.export(), 'application/json')})
    const found = readHarnesses(await owner.discovery.send({action: 'refresh'}, context.signal))
    await context.evidence.json('discovery', found)
    const candidate = found.candidates.find(item => item.path === executable && item.title === (profile === 'codex' ? 'Codex' : 'Claude Code'))
    assert.ok(candidate, 'The exact explicitly selected runtime was not observed')
    const review = readHarnessReview(await owner.discovery.send({action: 'review', candidate: candidate.id}, context.signal))
    await context.evidence.json('review', review)
    const receipt = await owner.discovery.send({action: 'add', candidate: candidate.id, review: review.review}, context.signal) as {agent: string}
    const reopen = async () => {await close(); storage = new MemoryStore(await Array.fromAsync(storage.read())); owner = await open()}
    await reopen()
    let agents = new Agents(owner.machine, {limits: owner.assembly.limits}, clock)
    assert.equal(agents.list().find(item => item.id === receipt.agent)?.available, true, JSON.stringify(agents.pending()))
    const id = await agents.open(receipt.agent), marker = 'berry-' + randomBytes(8).toString('hex')
    const replies: string[] = []
    for (const [index, text] of [
      `This is a connection check. Do not use tools or inspect files. Remember the marker ${marker} for this conversation and reply with that marker only.`,
      'Do not use tools or inspect files. What exact marker did I ask you to remember in my previous message? Reply with the marker only.',
    ].entries()) {
      const machine = owner.machine, running = machine.run(id)
      void running.catch(() => {})
      await machine.send(id, {id: 'native-check-' + index, content: text})
      const deadline = Date.now() + 150000
      for (;;) {
        context.signal.throwIfAborted()
        const records = (await machine.read(id, 0, 100)).records
        const completed = records.filter(record => record.direction === 'output' && (record.content as {type?: string})?.type === 'response.completed')
        const failed = records.filter(record => record.direction === 'output' && (record.content as {type?: string})?.type === 'response.failed')
        assert.equal(failed.length, 0, 'Original native turn failed; it will not be repeated')
        if (completed.length === index + 1 && machine.inspect(id).waitingInput) {replies.push(JSON.stringify(completed.at(-1)!.content)); break}
        assert.equal(machine.inspect(id).outcome, null, 'Conversation terminated before its reply')
        assert.ok(Date.now() < deadline, 'Original native response exceeded its finite allowance; no retry')
        await delay(100, undefined, {signal: context.signal})
      }
      await context.evidence.json('turn-' + index, {reply: replies[index], marker})
      assert.ok(replies[index]!.includes(marker), 'Native reply did not complete the connection check; no second turn will be sent')
      await reopen(); await running.catch(() => {})
      agents = new Agents(owner.machine, {limits: owner.assembly.limits}, clock)
      assert.equal(await agents.open(receipt.agent), id)
    }
    await context.evidence.json('result', {profile, marker, replies, sameInstance: true, instances: (await agents.instances()).items.length})
  },
  graders: [{id: 'native-continuation', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{marker: string; replies: string[]; sameInstance: boolean; instances: number}>('result')
    return {status: result.sameInstance && result.instances === 1 && result.replies.length === 2 && result.replies.every(reply => reply.includes(result.marker)) ? 'pass' : 'fail',
      explanation: 'Two real text turns with an independently chosen marker across Berry restart. Narrow native sign-in/protocol continuity witness, not broad task quality, tool safety or usage billing.', evidence: ['review', 'turn-0', 'turn-1', 'result', 'history.bundle']}
  }}],
})
