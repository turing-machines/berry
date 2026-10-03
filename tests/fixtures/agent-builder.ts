import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {TestContext} from 'node:test'
import {components} from '../../composition/components.ts'
import {buildAssembly, openAssembly, startAssembly} from '../../composition/assembly.ts'
import {buildFile} from '../../composition/build.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {setTimeout as delay} from 'node:timers/promises'
import {modelCalls} from './model-calls.ts'
import type {Json} from '../../machine/memory/value.ts'

export type Role = 'agent_builder' | 'develop' | 'verify' | 'conclude'
type Reply = Readonly<{call: string; args?: Json}> | Readonly<{answer: Json}>
export type Script = Readonly<{
  // One reply per model request of a worker position. The request's own text is supplied for assertions.
  develop: (round: number, text: string) => Reply
  verify: (round: number, text: string) => Reply
  conclude?: (text: string) => Reply
  // The delivery classifier's decisions, in order.
  evaluate: readonly string[]
}>

let assembly: Promise<Uint8Array> | undefined

// The shipped focused assembly, real Tools and real native connections; only
// inference is scripted. This proves the composition's mechanics, never the
// quality of a model's decisions.
export async function builderMachine(t: TestContext, script: Script) {
  const directory = mkdtempSync(join(tmpdir(), 'berry-builder-flow-')), path = join(directory, 'machine.sqlite')
  const workspace = join(directory, 'workspace')
  mkdirSync(workspace, {recursive: true})
  const host = await components({workspace, state: path, environment: {PATH: process.env.PATH ?? '/usr/bin:/bin'}})
  const rounds: Record<Role, number> = {agent_builder: 0, develop: 0, verify: 0, conclude: 0}
  const seen: {role: Role | 'evaluate'; text: string}[] = []
  let decisions = 0
  const opened = await openAssembly(path, await (assembly ??= buildAssembly('assemblies/agent-builder.yaml')), host.bind,
    {openrouter: 'controlled-builder-flow'}, async (_url, init) => {
      const request = JSON.parse(String(init!.body))
      if ('questions' in request) {
        const decision = script.evaluate[decisions++]
        assert.ok(decision, 'No scripted delivery decision remains')
        seen.push({role: 'evaluate', text: JSON.stringify(request.state)})
        return Response.json({model: request.model, usage: {input_tokens: 10, output_tokens: 1},
          answers: Object.fromEntries(Object.entries(request.questions as Record<string, {criteria: Record<string, string>}>).map(([name, question]) => {
            assert.ok(Object.hasOwn(question.criteria, decision), 'The scripted decision is not an offered alternative: ' + decision)
            return [name, {type: 'choice', choice: decision, confidence: 1,
              probabilities: Object.fromEntries(Object.keys(question.criteria).map(label => [label, label === decision ? 1 : 0]))}]
          }))})
      }
      const names: string[] = (request.tools ?? []).map((tool: any) => tool.function.name)
      const role: Role = names.includes('develop') ? 'agent_builder' : names.includes('build_agent') ? 'develop'
        : names.includes('browser_take_screenshot') ? 'verify' : 'conclude'
      assert.ok(!names.includes('install_agent'), 'No model is offered installation: ' + role)
      // Runtime observations accompany every request; the script reads the exchange itself.
      const {messages, pending} = modelCalls(request.messages.filter((message: any) =>
        !(typeof message.content === 'string' && message.content.startsWith('Execution budget remaining'))))
      const text = JSON.stringify(messages)
      seen.push({role, text})
      assert.ok(seen.length < 120, 'Controlled provider did not converge')
      let reply: Reply
      if (role === 'agent_builder') {
        const last = messages.at(-1)!
        reply = pending.size ? {answer: 'Working.'} : last.role === 'tool' ? {answer: last.content}
          : {call: 'develop', args: {goal: messages.findLast((message: any) => message.role === 'user')!.content}}
      } else if (role === 'conclude') reply = (script.conclude ?? (() => { throw new Error('Unexpected conclude request') }))(text)
      else {
        // A position's first request has no assistant turn yet; count rounds by those first requests.
        if (!messages.some((message: any) => message.role === 'assistant')) rounds[role]++
        reply = script[role](rounds[role], text)
      }
      const message = 'answer' in reply
        ? {role: 'assistant', content: typeof reply.answer === 'string' ? reply.answer : JSON.stringify(reply.answer)}
        : {role: 'assistant', content: null, tool_calls: [{index: 0, id: 'call-' + seen.length, type: 'function',
          function: {name: reply.call, arguments: JSON.stringify(reply.args ?? {})}}]}
      const finish_reason = 'answer' in reply ? 'stop' : 'tool_calls', usage = {prompt_tokens: 100, completion_tokens: 10}
      if (!request.stream) return Response.json({choices: [{finish_reason, message}], usage})
      return new Response(`data: ${JSON.stringify({id: 'fixture', choices: [{index: 0, delta: message, finish_reason}], usage})}\n\ndata: [DONE]\n\n`,
        {headers: {'content-type': 'text/event-stream'}})
    }, host.code, host.environment, host.files)
  const {machine} = opened
  // The ordinary Host drives accepted work exactly as it does for a served machine.
  const server = new Host(machine, {limits: opened.assembly.limits, token: 'controlled-builder-flow-owner-token-0000'}, new SystemClock())
  await server.listen()
  t.after(async () => { await server.close(); await host.close(); rmSync(directory, {recursive: true, force: true}) })
  assert.equal(await startAssembly(machine, opened.assembly, Date.now()), undefined, 'The focused assembly starts no work by itself')
  // Open the installed builder the way Agents does: one conversation instance of its selected preparation.
  const {timeout, ...budget} = opened.assembly.limits
  const conversation = await machine.invoke(machine.selections.find(item => item.id === 'agent_builder')!.preparation!, 'agent_builder',
    undefined, {...budget, deadline: Date.now() + timeout})
  let inputs = 0
  const ask = async (goal: string) => {
    const calls = () => machine.inspect(conversation).calls.filter(item => item.target?.definition.name === 'develop')
    const before = calls().length, deadline = Date.now() + 60000
    await machine.send(conversation, {id: 'input-' + ++inputs, content: goal})
    for (;;) {
      const view = machine.inspect(conversation), call = calls()[before]
      // Finished development, its notification consumed and the conversation waiting again.
      if (call?.outcome && view.waitingInput && view.calls.every(item => item.outcome) && view.calls.at(-1) !== call) return call.outcome
      assert.equal(view.outcome, null, 'The builder conversation terminated: ' + JSON.stringify(view.outcome))
      assert.ok(Date.now() < deadline, 'The controlled development did not finish: ' + seen.map(item => item.role).join(','))
      await delay(10)
    }
  }
  // A real accepted preparation that an accepted decision can install.
  const sample = async () => {
    const source = join(directory, 'sample')
    mkdirSync(source, {recursive: true})
    writeFileSync(join(source, 'berry.yaml'), 'entry: delivered_sample\n')
    writeFileSync(join(source, 'delivered_sample.md'), '---\nname: delivered_sample\ndescription: Return the supplied text.\nlanguage: javascript\ninput:\n  type: string\n---\nexport default function(input) { return input }\n')
    return machine.prepare(await buildFile(join(source, 'berry.yaml')), [])
  }
  const installs = () => machine.executions.flatMap(execution => machine.inspect(execution.id).calls)
    .filter(call => call.target?.definition.name === 'install_agent')
  return {machine, conversation, ask, sample, seen, installs}
}

const root = 'sha256:' + 'c'.repeat(64)
export const candidate = (selection: Json = {id: 'sample', version: 0, root}): Json => ({summary: 'Candidate retained.',
  artifacts: [{root: selection && typeof selection === 'object' && 'root' in selection ? selection.root : root, kind: 'prepared'}],
  services: [], schedules: [], selection, limitations: []})
export const observation = (status: 'passed' | 'failed' | 'not_observed', evidence: string): Json => ({summary: evidence,
  coverage: [{requirement: 'Returns the supplied text.', status, evidence}], limitations: []})
