import assert from 'node:assert/strict'
import {wordCountFixture} from '../fixtures/word-count-component.ts'
import {randomBytes} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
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
import {Agents, agentId} from '../../machine/agents.ts'
import {readHarnesses, readHarnessReview} from '../../server/harnesses.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import type {InputRequest} from '../../machine/ui/input.ts'
import type {SurfaceReference} from '../../machine/ui/content.ts'

export default scenario({id: 'harness-native', version: '4', boundary: 'api', modelMode: 'live', resources: ['native-harness'], timeoutMs: 360000, evidenceBytes: 67108864,
  description: 'An explicitly selected native account uses a captured Berry Tool through MCP and recalls its independent result after an isolated Berry restart. No credential file is read or copied by the evaluator.',
  async run(context) {
    const {profile, executable, nativeHome} = context.input
    if (!['codex', 'claude'].includes(String(profile)) || typeof executable !== 'string' || !isAbsolute(executable)
      || typeof nativeHome !== 'string' || !isAbsolute(nativeHome)) throw new Error('Select an exact observed native executable and its authorized account home')
    const clock = new SystemClock(), declaration = join(context.workspace, 'assembly.yaml')
    const scopes = context.input.scopes === true, extra = scopes ? ["computer.read_text", 'word-count'] : ["computer.read_text"]
    await writeFile(declaration, 'packages: {berry/local-computer: {version: "2"}' + (scopes?', word-count-fixture: {version: "1"}':'') + '}\ncapabilities: ' + JSON.stringify([...extra,
      "machine.call.read","machine.call.send","machine.call.cancel","machine.user.request","machine.user.terminal","machine.user.respond","machine.ui.unpublish",
      "machine.ui.publish","machine.instance.send","machine.instance.read","machine.instance.state.read","machine.instance.state.write","machine.catalog.read","machine.execution.list"])
      + '\nentry: null\npermissions: ' + JSON.stringify([...extra,"machine.catalog.read","machine.execution.list"]) + '\nlimits: {calls: 256, steps: 2048, concurrency: 4, timeout: 300000}\n')
    const bytes = await buildAssembly(declaration), configuration = assemblyConfiguration(bytes)
    const path = dirname(executable) + (process.platform === 'win32' ? ';' : ':') + (process.env.PATH ?? '')
    let storage = new MemoryStore()
    const open = async () => {
      const host = await new HostComponents({workspace: context.workspace, state: join(context.directory, 'machine.sqlite'), environment: {PATH: path,...Object.fromEntries(['SystemRoot','TEMP','TMP','APPDATA','LOCALAPPDATA'].flatMap(name=>process.env[name] ? [[name,process.env[name]!]] : []))}}, undefined, configuration, scopes?[wordCountFixture()]:[], undefined, undefined, context.log).open()
      const {machine, assembly} = await openAssembly(storage, bytes, host, {}, fetch, host.code, undefined, undefined, undefined, context.log)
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
    const receipt = await owner.discovery.send({action: 'add', candidate: candidate.id, review: review.review}, context.signal) as {agent: string; installation: string}
    const reopen = async () => {await close(); storage = new MemoryStore(await Array.fromAsync(storage.read())); owner = await open()}
    await reopen()
    const selection = owner.machine.selections.find(item => item.id === receipt.installation)!
    const prepared = owner.machine.installations.find(item => item.root === selection.preparation)!, original = prepared.installation
    const permissions = [...original.permissions, "computer.read_text"]
    const source = await readFile('bundles/acp/conversation.md', 'utf8')
    const resourceTool = {path: 'call_tool.md', content: await readFile('bundles/acp/call_tool.md', 'utf8')}
    const root = await owner.machine.prepare(packageBundle(buildComposition([{path:'conversation.md',content:source}, resourceTool], 'conversation', [], ['acp.session', ...permissions]),
      {name:prepared.package!.name,version:'2'}, {conversation:{entry:'conversation',title:'Native MCP',description:'Explicit read-only delegation'}}), permissions, original.connections)
    await owner.machine.selectInstallation(selection.id, selection.version, root)
    let agents = new Agents(owner.machine, {limits: owner.assembly.limits}, clock)
    assert.equal(agents.list().find(item => item.id === receipt.agent)?.available, true, JSON.stringify(agents.pending()))
    const id = await agents.open(receipt.agent), marker = 'berry-' + randomBytes(8).toString('hex'), file = 'native-mcp-' + randomBytes(8).toString('hex') + '.txt'
    await writeFile(join(context.workspace, file), marker + '\n')
    const replies: string[] = []
    const answered = new Set<string>()
    const observationPermissions = [...new Set([...original.permissions, ...extra, "machine.catalog.read", "machine.execution.list"])]
    const observationRoot = await (async () => {
      const source = "---\nname: observe\ndescription: Read the common native work observation.\nlanguage: javascript\ntools: [machine.catalog.read, machine.execution.list]\n---\n"
        + "export default async function (_, tools) { return {machine: await tools[\"machine.catalog.read\"]({select:[\"$.machine.summary\",\"$.machine.agents\",\"$.machine.work\"]}), communication: await tools[\"machine.execution.list\"]({limit:32})} }"
      return owner.machine.prepare(buildComposition([{path:'observe.md',content:source}], 'observe', [], observationPermissions), observationPermissions)
    })()
    const observeWork = async (executions: string[], label: string) => {
      const entry = owner.machine.installations.find(item=>item.root===observationRoot)!.installation.exports[0]!
      const probe = await owner.machine.start(entry.target, undefined, observationPermissions,
        {calls:8,steps:24,concurrency:1,deadline:Date.now()+30000})
      const outcome = await owner.machine.run(probe)
      assert.equal(outcome.status,'completed')
      const data = outcome.content as {machine:{values:Record<string,unknown>};communication:{items:{executionId:string}[]}}
      const summary = data.machine.values['$.machine.summary']
      assert.ok(Buffer.byteLength(JSON.stringify(summary))<=4096)
      const work = data.machine.values['$.machine.work'] as {items:{executionId:string;request?:{preview:string};recent:unknown[]}[]}
      for (const execution of executions) {
        const item = work.items.find(item=>item.executionId===execution)
        assert.ok(item?.request && item.recent.length, 'Machine work must expose the native original request and public result')
        assert.ok(JSON.stringify(item.recent).includes(execution === id ? marker : '5'), 'Advisory activity must not replace the native public answer')
        assert.deepEqual(data.communication.items.find(item=>item.executionId===execution), item,
          'Both readers must project identical native work evidence when their scopes allow the same execution')
      }
      await context.evidence.json('machine-work-' + label, data)
    }
    const answerPermissions = async (execution: string, tool: string, scope: string) => {
      const machine = owner.machine
      for (const call of machine.inspect(execution).calls) {
        if (call.target?.id !== "machine.user.request" || call.outcome?.status !== 'completed' || answered.has(call.id)) continue
        const request = await machine.value(call.args!) as unknown as InputRequest
        assert.ok(request.question.includes(scope) && request.question.includes(tool), 'Only the exact fixture operation can be authorized')
        const choices = request.options.filter(option => option.label.startsWith('Allow once: '))
        assert.equal(choices.length, 1); assert.ok(answered.size < 4)
        answered.add(call.id)
        await context.evidence.json('permission-' + answered.size, {request, call:call.id})
        const ui = owner.host.channels(machine).find(channel => channel.name === 'ui')!
        const action = await ui.send!({operation:'act',machineId:machine.id,generation:machine.generation,source:call.outcome.content as SurfaceReference,
          action:'answer',input:{status:'answered',selected:[choices[0]!.id],text:''},requestId:'native-permission-' + answered.size}, context.signal) as {executionId:string}
        assert.equal((await machine.run(action.executionId)).status,'completed')
      }
    }
    const delegatedCalls = (id: string): Awaited<ReturnType<typeof owner.machine.inspect>>['calls'] => owner.machine.inspect(id).calls.flatMap(call => [call, ...(call.childId ? delegatedCalls(call.childId) : [])])
    const readPrompt = (file: string) => `Use only the Berry MCP call_tool to first inspect id "computer.read_text" (omit arguments), then call the same id with arguments set to the JSON string ${JSON.stringify(JSON.stringify({path:file}))}. Do not use native file or terminal tools, inspect other paths or delegate. Remember the file's marker and reply with that marker only.`
    if (scopes) {
      const counterPermissions = [...original.permissions, 'word-count']
      const counterRoot = await owner.machine.prepare(packageBundle(buildComposition([{path:'conversation.md',
        content:source}, resourceTool], 'conversation', [], ['acp.session', ...counterPermissions]),
      {name:'test/native-counter',version:'1'}, {conversation:{entry:'conversation',title:'Counter',description:'A distinct captured catalog in the same native workspace'}}),counterPermissions,original.connections)
      await owner.machine.selectInstallation('native-counter',0,counterRoot)
      const counter = await agents.open(agentId('native-counter','conversation'))
      const phrase = 'one two berry-' + randomBytes(8).toString('hex') + ' four five'
      const jobs = [{id, tool:"computer.read_text", scope:file,
        prompt:readPrompt(file)},
      {id:counter, tool:'word-count', scope:phrase,
        prompt:`Use only the Berry MCP call_tool to inspect id "word-count" (omit arguments), then call that id with arguments set to the JSON string ${JSON.stringify(JSON.stringify(phrase))}. Do not use native file/terminal tools or any other tool. Reply with the resulting number only.`}]
      const running = jobs.map(job => owner.machine.run(job.id).catch(()=>{}))
      context.defer('scoped-conversations',async()=>{await close();await Promise.all(running)})
      await Promise.all(jobs.map(job => owner.machine.send(job.id,{id:'native-scope-' + job.tool,content:job.prompt})))
      const completed = new Map<string,string>(), deadline = Date.now() + 150000
      while (completed.size < jobs.length) {
        context.signal.throwIfAborted()
        for (const job of jobs) {
          if (completed.has(job.id)) continue
          await answerPermissions(job.id,job.tool,job.scope)
          const records = (await owner.machine.read(job.id,0,128)).records
          const responses = records.filter(record=>record.direction==='output' && (record.content as {type?:string})?.type==='response.completed')
          if (responses.length && owner.machine.inspect(job.id).waitingInput)
            completed.set(job.id,responses.map(record=>(record.content as {response:{content:string}}).response.content).join('\n'))
          assert.equal(owner.machine.inspect(job.id).outcome,null)
        }
        assert.ok(Date.now()<deadline,'The original scoped turns timed out; no retry')
        await delay(100,undefined,{signal:context.signal})
      }
      assert.ok(completed.get(id)!.includes(marker)); assert.match(completed.get(counter)!, /\b5\b/)
      const results = []
      for (const job of jobs) {
        const calls = delegatedCalls(job.id).filter(call=>extra.includes(call.target?.id ?? ''))
        assert.equal(calls.length,1); assert.equal(calls[0]!.target!.id,job.tool); assert.equal(calls[0]!.outcome?.status,'completed')
        const args = await owner.machine.value(calls[0]!.args!)
        assert.deepEqual(args,job.tool==='word-count' ? phrase : {path:file})
        if (job.tool==='word-count') assert.equal(calls[0]!.outcome!.content,5)
        else assert.ok(JSON.stringify(calls[0]!.outcome).includes(marker))
        results.push({instance:job.id,tool:job.tool,call:calls[0]!.id,args,outcome:calls[0]!.outcome,reply:completed.get(job.id)})
      }
      await observeWork(jobs.map(job=>job.id),'scopes')
      await context.evidence.json('result',{scopes:true,profile,sameWorkspace:true,results,observed:true})
      return
    }
    let completedCount = 0
    for (const [index, text] of [
      readPrompt(file),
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
        await answerPermissions(id,"computer.read_text",file)
        if (completed.length > completedCount && machine.inspect(id).waitingInput) {
          replies.push(completed.slice(completedCount).map(record => (record.content as {response:{content:string}}).response.content).join('\n'))
          completedCount = completed.length
          break
        }
        assert.equal(machine.inspect(id).outcome, null, 'Conversation terminated before its reply')
        assert.ok(Date.now() < deadline, 'Original native response exceeded its finite allowance; no retry')
        await delay(100, undefined, {signal: context.signal})
      }
      await context.evidence.json('turn-' + index, {reply: replies[index], marker})
      assert.ok(replies[index]!.includes(marker), 'Native reply did not complete the connection check; no second turn will be sent')
      const delegated = delegatedCalls(id).filter(call => call.target?.id === "computer.read_text")
      assert.equal(delegated.length, 1, 'The native harness must call the captured Berry Tool exactly once')
      assert.equal(delegated[0]!.outcome?.status, 'completed')
      assert.ok(JSON.stringify(delegated[0]!.outcome).includes(marker))
      await context.evidence.json('delegated-' + index, {call:delegated[0]!.id,outcome:delegated[0]!.outcome})
      await observeWork([id],String(index))
      await reopen(); await running.catch(() => {})
      agents = new Agents(owner.machine, {limits: owner.assembly.limits}, clock)
      assert.equal(await agents.open(receipt.agent), id)
    }
    await context.evidence.json('result', {profile, marker, replies, sameInstance: true, delegated: true, instances: (await agents.instances()).items.length})
  },
  graders: [{id: 'native-continuation', version: '4', required: true, async assess(evidence) {
    const scopes = await evidence.json<{scopes?:boolean;sameWorkspace?:boolean;results?:{instance:string;tool:string;outcome:{status:string}}[]}>('result')
    if (scopes.scopes) return {status:scopes.sameWorkspace && scopes.results?.length===2 && new Set(scopes.results.map(item=>item.instance)).size===2
      && scopes.results.every(item=>item.outcome.status==='completed') && new Set(scopes.results.map(item=>item.tool)).size===2 ? 'pass' : 'fail',
      explanation:'Two actual native sessions share one workspace and component but execute their own different captured MCP Tools. This does not sandbox native host-account authority.',evidence:['review','result','history.bundle']}
    const result = await evidence.json<{marker: string; replies: string[]; sameInstance: boolean; delegated: boolean; instances: number}>('result')
    return {status: result.delegated && result.sameInstance && result.instances === 1 && result.replies.length === 2 && result.replies.every(reply => reply.includes(result.marker)) ? 'pass' : 'fail',
      explanation: 'Actual Control read through native MCP, independent marker and recall across Berry restart. Does not qualify arbitrary native tools or task quality.', evidence: ['review', 'turn-0', 'turn-1', 'delegated-0', 'delegated-1', 'result', 'history.bundle']}
  }}],
})
