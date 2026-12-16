import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {LocalComputerResource} from '../../adapters/computer/resource.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {systemEnvironment} from '../../adapters/secrets/environment.ts'
import {cliInvocation, terminalLine} from '../../tests/fixtures/cli-process.ts'
import {launch} from '../../tests/fixtures/cli-runtime.ts'
import {completion, openRouterServer} from '../../tests/fixtures/openrouter-server.ts'
import {interrupted} from '../../utils/promise.ts'
import {scenario} from '../scenario.ts'

export default scenario({id: 'shell-interrupted-context', version: '3', boundary: 'api', modelMode: 'controlled',
  timeoutMs: 60000, evidenceBytes: 65536,
  description: 'Interrupt an agent after a workspace read, visit Packages, reopen the session and continue from its original task and receipt.',
  async run(context) {
    const {workspace, profile, signal} = context
    const name = 'review-' + randomUUID().slice(0, 8)
    const instruction = 'Inspect order ' + randomUUID()
    const resume = 'Continue'
    await writeFile(join(workspace, 'brief.txt'), instruction)
    const read = Promise.withResolvers<void>()
    let reads = 0, writes = 0
    const provider = await openRouterServer(profile, (_path, body, response) => {
      const answer = (content: string) => completion(response, body.model, {content}, 'stop')
      if (!body.tools?.length) return answer(JSON.stringify({result: {title: 'Shell evaluation'}}))
      const messages: {role: string; content: string; tool_call_id?: string}[] = body.messages
      const wire = messages.filter(m => m.role !== 'system').map(m => m.content).join('\n')
      const tool = (id: string, name: string, args: object) => completion(response, body.model,
        {tool_calls: [{index: 0, id, type: 'function', function: {name, arguments: JSON.stringify(args)}}]}, 'tool_calls')
      if (wire.includes(resume)) {
        const file = /Create (review-[a-f0-9]{8}\.md)/.exec(wire)?.[1]
        const content = /Inspect order [a-f0-9-]{36}/.exec(wire)?.[0]
        if (!file || !content) return answer('No pending task.')
        if (messages.some(m => m.tool_call_id === 'save')) return answer('Finished the agent.')
        writes++
        return tool('save', 'files_write', {path: file, content})
      }
      if (wire.includes('brief.txt')) {
        if (messages.some(m => m.tool_call_id === 'brief')) {read.resolve(); return}
        reads++
        return tool('brief', 'files_read_text', {path: 'brief.txt'})
      }
      if (messages.some(m => m.tool_call_id === 'inventory')) return answer('Inventory complete.')
      return tool('inventory', 'package_list', {})
    })
    context.defer('provider', provider.close)
    const env = {...systemEnvironment(), BERRY_CONFIG_DIR: profile, BERRY_AUTO_UPDATE: '0',
      BERRY_MODEL_PROVIDER: 'openrouter', BERRY_MODEL: 'minimax/minimax-m3', OPENROUTER_API_KEY: 'fixture-key', NODE_OPTIONS: provider.preload}
    await launch({signal, after: cleanup => context.defer('host', async () => {await cleanup()})}, profile, undefined, undefined, env, workspace)
    const computer = new LocalComputerResource('shell-eval', env, new SystemClock())
    context.defer('terminal', () => computer.close())
    const [command, args] = cliInvocation(env, ['run', resolve('agents/shell')])
    const term = await computer.start({command, args, cwd: workspace, timeout: null, bytes: 65536, terminal: {rows: 30, cols: 120}}, [], undefined, signal)
    const key = (chars: string) => term.write(chars, false, signal)
    const see = (pattern: RegExp) => terminalLine(term, pattern, signal)
    context.collect('screen', async () => {await context.evidence.json('screen', (await term.read()).screen!.lines)})
    const first = await see(/\[1\] Shell [^│]*◆/)
    const original = /\[1\] Shell · ([a-f0-9]{12})/.exec(first[0]!)![1]
    await key('/new\r')
    await see(new RegExp('\\[1\\] Shell · (?!' + original + ')[a-f0-9]{12}\\s+◆'))
    await see(/^minimax\/minimax-m3/)
    await key('List installed packages\r')
    await see(/Inventory complete\./)
    await key('Create ' + name + '.md using the instruction in brief.txt\r')
    await interrupted(read.promise, signal)
    await see(/• Read brief\.txt/)
    await key('\x1b')
    await see(/■ Interrupted/)
    await key('/new\r')
    await see(/\[1\] Shell · [a-f0-9]{12}\s+◆/)
    await key('/packages\r')
    await see(/\[2\] Packages\s+◆/)
    await key('\x1b')
    await see(/Choose panel/)
    await key('Browse sessions\r')
    await see(/\[2\] Sessions\s+◆/)
    await see(/Shell evaluation\s+berry\.shell/)
    await key('Shell evaluation\r')
    await see(/■ Interrupted/)
    await key(resume + '\r')
    const screen = await see(/Finished the agent\.|No pending task\./)
    const actual = await readFile(join(workspace, name + '.md'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    await context.evidence.json('continuation', {instruction, actual, reads, writes,
      finished: screen.some(line => line.includes('Finished the agent.'))})
    assert.deepEqual(provider.failures, [])
  },
  graders: [{id: 'completed-task', version: '1', required: true, async assess(evidence) {
    const {instruction, actual, reads, writes, finished} = await evidence.json<{
      instruction: string; actual: string | null; reads: number; writes: number; finished: boolean
    }>('continuation')
    return {status: actual === instruction && reads === 1 && writes === 1 && finished ? 'pass' : 'fail',
      explanation: 'The named agent must contain the instruction obtained before cancellation, with one read and one write.',
      evidence: ['continuation', 'screen']}
  }}],
})
