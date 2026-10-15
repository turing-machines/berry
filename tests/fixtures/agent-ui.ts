import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {testLog} from '../diagnostics.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import { models } from '../../composition/models.ts'
import { compose } from '../../composition/compose.ts'
import { buildComposition } from '../../native/build.ts'
import { compositionLoader } from '../../composition/native.ts'
import {packageBundle} from '../../machine/package.ts'
import { Agents } from '../../machine/agents.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import type {History} from '../../machine/history/history.ts'

// Real native source, loader, SDK, and journal; only provider responses are controlled.
export async function agentFixture(path: string, unavailable = false, log = testLog()) {
  const requests: { messages: { role: string; content: unknown }[] }[] = []
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], { openrouter: 'fixture' }, async (_url, init) => {
    const request = JSON.parse(init!.body as string) as typeof requests[number]
    requests.push(request)
    const name = request.messages.find(message => message.role === 'system')!.content
    const input = request.messages.findLast(message => message.role === 'user' && !String(message.content).startsWith('Allowance:'))!.content
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: `${name}: ${input}` } }],
      usage: { prompt_tokens: 20, completion_tokens: 10 } })
  }, ['openrouter-haiku'])
  const source = (name: string, conversation = false, tools: readonly string[] = []) => ({ path: `${name}.md`, content: `---
name: ${name}
description: ${name} interaction witness.
model: {select: {operation: generation}}
tools: ${JSON.stringify(tools)}
${conversation ? 'conversation: true\nport: {input: true, output: true, limits: {messages: 64, bytes: 1048576, pending: 8}}\n' : ''}---
${name}` })
  if (unavailable) {
    const retired = { id: 'retired', version: '1', tool: { definition: { name: 'retired', description: 'Removed fixture resource' },
      async execute() { throw new Error('Unavailable agent must not execute') } } }
    const previous = await compose(path, [...catalog.bindings, retired], 2,
      {log, load: compositionLoader(catalog, ['openrouter-haiku', 'retired']) })
    try {
      const root = await previous.prepare(packageBundle(buildComposition([source('unavailable', true, ['retired'])], 'unavailable', [], ['retired']), {name:'test/unavailable',version:'1'}, {unavailable:{title:'unavailable',description:'Unavailable fixture agent',entry:'unavailable'}}), ['openrouter-haiku', 'retired'])
      await previous.selectInstallation('unavailable', 0, root)
    }
    finally { await previous.close() }
  }
  let history: History
  const machine = await compose(path, catalog.bindings, owner => {history = owner; return 2}, {log, load: compositionLoader(catalog, ['openrouter-haiku']) })
  const root = await machine.prepare(packageBundle(buildComposition([source('assistant', true, ['internal']), source('internal')],
    'assistant'), {name:'test/assistant',version:'1'}, {assistant:{title:'assistant',description:'Assistant interaction witness',entry:'assistant'}}), ['openrouter-haiku'])
  if (!machine.selections.some(item => item.id === 'assistant')) await machine.selectInstallation('assistant', 0, root)
  const exports = [...machine.installations.find(item => item.root === root)!.installation.exports]
  const entry = exports.find(entry => entry.name === 'assistant')!
  // Independent applications declare their own entry. Reusable exports in one
  // composition must not become installed applications merely by being public.
  for(const [name,id] of [['finite','finite'],['tutor','fixture']] as const) {
    const prepared=await machine.prepare(packageBundle(buildComposition([source(name,name==='tutor')],name), {name:'test/'+name,version:'1'}, {[name]:{title:name === 'finite' ? 'Finite' : name,description:'Independent fixture agent',entry:name}}),['openrouter-haiku'])
    exports.push(...machine.installations.find(item=>item.root===prepared)!.installation.exports)
    if(!machine.selections.some(item=>item.id===id))await machine.selectInstallation(id,0,prepared)
  }
  const agents = new Agents(machine, {entry, limits: {calls: 16, steps: 64, concurrency: 2, timeout: 180000}}, new SystemClock()).list()
  const publicEntry = (name: string) => ({...exports.find(entry => entry.name === name)!, id: agents.find(agent => agent.name === name)!.id})
  // A retained fixture can reopen after its installation was removed. Resolve
  // launcher entries only for scenarios that actually use the launcher.
  return { machine, history: history!, entry, requests, get assistant() { return publicEntry('assistant') }, get tutor() { return publicEntry('tutor') }, get finite() { return publicEntry('finite') } }
}
