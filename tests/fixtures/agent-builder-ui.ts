import {modelDefaults} from '../../composition/model-defaults.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {modelCalls, offeredTools} from './model-calls.ts'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import {stringify} from 'yaml'
import { dirname, join } from 'node:path'
import { HostComponents } from '../../composition/components.ts'
import { buildAssembly, openAssembly, startAssembly } from '../../composition/assembly.ts'

// Actual shipped assembly, tools, guest code and SDK; only inference is controlled.
export async function agentBuilderFixture(path: string, bytes?: Uint8Array) {
  bytes ??= await buildAssembly('assemblies/assistant/machine.yaml')
  const workspace = join(dirname(path), 'workspace')
  mkdirSync(workspace, { recursive: true })
  const host = await new HostComponents({ workspace, state: path, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin' } }).open()
  const requests: { model: string; stream?: boolean; messages: any[]; tools?: any[] }[] = []
  try {
    const opened = await openAssembly(path, bytes, host, { openrouter: 'controlled-development-witness' }, async (_url, init) => {
      const request = JSON.parse(init!.body as string) as typeof requests[number]
      if ('questions' in request) {
        // The delivery classifier receives the machine-passed goal, candidate and observation.
        const classification = request as unknown as {model: string; questions: Record<string, {criteria: Record<string, string>}>;
          state: {input: {goal: string; candidate: {selection: unknown}; observation: {coverage: {status: string}[]}}}}
        assert.equal(classification.model, 'typesafe/jev-1.13')
        assert.ok(classification.state.input.observation.coverage.every(row => row.status === 'passed'))
        assert.ok(classification.state.input.candidate.selection)
        requests.push(request)
        return Response.json({model: classification.model, answers: Object.fromEntries(Object.entries(classification.questions)
          .map(([name, question]) => {
            const choice = 'accepted'
            assert.ok(Object.hasOwn(question.criteria, choice))
            return [name, {type: 'choice', choice, confidence: 1,
              probabilities: Object.fromEntries(Object.keys(question.criteria).map(label => [label, label === choice ? 1 : 0]))}]
          })),
          usage: {input_tokens: 100, output_tokens: 10}})
      }
      const completion = (message: Record<string, any>, finish_reason: string) => {
        const usage = { prompt_tokens: 100, completion_tokens: 20 }
        if (!request.stream) return Response.json({ choices: [{ finish_reason, message }], usage })
        const delta = { ...message, ...(message.tool_calls ? { tool_calls: message.tool_calls.map((call: object, index: number) => ({ ...call, index })) } : {}) }
        return new Response(`data: ${JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason }], usage })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } })
      }
      const call = (name: string, args: unknown, content: string | null = null) => completion({ role: 'assistant', content,
        tool_calls: [{ id: 'tool-call', type: 'function', function: { name: offered.name(name), arguments: JSON.stringify(args) } }] }, 'tool_calls')
      const answer = (text: string) => completion({ role: 'assistant', content: text }, 'stop')
      assert.equal(request.model, new OpenRouterComponent().describe().models.find(model => model.connection === modelDefaults.generation.request)!.id)
      requests.push(request)
      assert.ok(requests.length <= 100, 'Controlled journey exceeded its inference allowance')
      const {messages, pending} = modelCalls(request.messages.filter(message => !(typeof message.content === 'string' && message.content.startsWith('Allowance:'))))
      if (pending.size) return answer('Waiting for accepted work.')
      const last = messages.at(-1)!
      const text = messages.findLast(message => message.role === 'user')!.content as string
      const names = request.tools?.map(tool => tool.function.name) ?? []
      const offered = offeredTools(names)
      const instructions = messages.find(message => message.role === 'system')?.content
      assert.equal(typeof instructions, 'string')
      if (instructions.startsWith('You are Agent Builder.')) {
        if (last.role !== 'tool') return call('develop', {goal: text}, 'Checking the requested agent.')
        const receipt = JSON.parse(last.content)
        assert.deepEqual(receipt.agents, ['notebook'], 'The delivered receipt names the public agents in the selected package')
        assert.ok(receipt.preparation)
        return answer('Verified and selected the requested revision.')
      }
      if (instructions.startsWith('Call format_note with the supplied text.')) {
        assert.ok(offered.has('format_note'))
        return last.role === 'tool' ? answer(last.content) : call('format_note', { input: text })
      }
      // The one development invocation moves through its positions; read the current position's exact input.
      const chain = opened.machine.executions.findLast(item => item.target.definition.name === 'develop')!
      const view = opened.machine.inspect(chain.id)
      const scope = await opened.machine.value(view.position ? view.position.input! : view.input!) as any
      const previousTool = messages.findLast(message => message.tool_calls)?.tool_calls[0].function.name
      if (instructions.startsWith('You are the independent observer.')) {
        assert.equal(view.position?.target.definition.name, 'verify')
        if (last.role !== 'tool') return call("machine.package.start", {root: scope.candidate.artifacts[0].root, entry: 'notebook', input: 'trial'})
        const observed = JSON.parse(last.content)
        assert.equal(observed.error, undefined, JSON.stringify(observed))
        if (observed.waitingInput && observed.output?.type === 'response.completed') {
          const expected = scope.goal.includes('Revise') ? 'second: TRIAL' : 'first: TRIAL'
          assert.equal(observed.output.response.content, expected)
          return answer(JSON.stringify({summary: 'Observed the expected notebook response.',
            coverage: [{requirement: 'The notebook returns the prefixed uppercase input.', status: 'passed',
              evidence: `Started the prepared notebook with trial; it answered ${expected}.`}], limitations: [], status: 'completed'}))
        }
        return call("machine.execution.observe", {execution: observed.executionId})
      }
      assert.ok(instructions.startsWith('You build what the goal asks for'), 'Expected the authored development position')
      assert.ok(!view.position || view.position.target.definition.name === 'develop')
      const revision = scope.goal.includes('Revise') ? 'second' : 'first'
      if (last.role === 'user') return call("machine.context.read", {})
      if (offered.is(previousTool, "machine.context.read")) {
        assert.ok(last.content.includes('Create a notebook agent.'), 'The builder reads the original conversation')
        assert.ok(offered.has("computer.write_stdin"), 'The builder must be able to continue its process sessions')
        return call("computer.exec", {command: process.execPath, args: ['-e',
          "process.stdout.write('ready\\n');let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>input+=chunk);process.stdin.on('end',()=>process.stdout.write('done:'+input));"], yield_time_ms: 0})
      }
      assert.equal(last.role, 'tool')
      const result = JSON.parse(last.content)
      assert.equal(result.error, undefined)
      if (offered.is(previousTool, "computer.exec")) {
        assert.equal(result.state, 'running')
        return call("computer.write_stdin", {session_id: result.session_id, after: result.cursor, chars: 'pipeline', end: true, yield_time_ms: 1000})
      }
      if (offered.is(previousTool, "computer.write_stdin")) {
        if (result.state === 'running') return call("computer.write_stdin", {session_id: result.session_id, after: result.cursor, yield_time_ms: 1000})
        assert.equal(result.exitCode, 0)
        const output = messages.filter((message, index) => message.role === 'tool'
          && offered.is(messages[index - 1]?.tool_calls?.[0]?.function.name, "computer.write_stdin"))
          .map(message => JSON.parse(message.content).stdout).join('')
        assert.match(output, /done:pipeline/)
        const sources = [
        { path: 'main.md', content: `---
name: notebook
description: Notebook ${revision} revision.
conversation: true
model: {select: {operation: generation}, max_output_tokens: 256}
tools: [format_note]
port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 8}}
---
Call format_note with the supplied text. Return its result unchanged.` },
        { path: 'format.md', content: `---
name: format_note
description: Format a note deterministically.
language: javascript
input: {type: string}
---
export default function(input) { return '${revision}: ' + input.toUpperCase() }` },
        ]
        // Controlled author fixture writes the same files a model would create;
        // compilation still runs through the real workspace manifest Tool.
        const project = join(workspace, revision)
        mkdirSync(project, {recursive: true})
        for (const source of sources) writeFileSync(join(project, source.path), source.content)
        writeFileSync(join(project, 'package.yaml'), stringify({kind: 'agent', name: 'test/notebook', version: revision, title: 'Notebook', description: `Notebook ${revision} revision.`, entry: 'notebook'}))
        return call("machine.package.build", {manifest: revision + '/package.yaml'})
      }
      if (offered.is(previousTool, "machine.package.build")) return call("machine.package.prepare", { root: result.root })
      if (offered.is(previousTool, "machine.package.prepare")) {
        // A revision keeps the existing selection: its ID and current version come from the machine.
        const selection = opened.machine.selections.find(item => item.id === 'notebook')
        return answer(JSON.stringify({summary: 'Prepared notebook ' + revision + ' revision.',
          artifacts: [{root: result.root, kind: 'prepared'}], services: [], schedules: [], plan: [{item: 'Notebook formats a note.', status: 'done'}], verification: [], limitations: [],
          selection: {id: 'notebook', version: selection?.version ?? 0, root: result.root}}))
      }
      throw new Error('Unexpected controlled builder step: ' + previousTool)
    }, host.code, undefined, host.files)
    const executionId = await startAssembly(opened.machine, opened.assembly, Date.now())
    return { ...opened, executionId, requests, host, bytes }
  } catch (error) { await host.close(); throw error }
}
