import { readFileSync } from 'node:fs'
import { models } from '../../composition/models.ts'
import { compose } from '../../composition/compose.ts'
import { buildComposition } from '../../routines/build.ts'
import { compositionLoader } from '../../routines/load.ts'

// Real native source, loader, SDK, and journal; only provider responses are controlled.
export async function agentFixture(path: string) {
  const requests: { messages: { role: string; content: unknown }[] }[] = []
  const catalog = models(readFileSync('assemblies/models.yaml', 'utf8'), { openrouter: 'fixture' }, async (_url, init) => {
    const request = JSON.parse(init!.body as string) as typeof requests[number]
    requests.push(request)
    const name = request.messages.find(message => message.role === 'system')!.content
    const input = request.messages.findLast(message => message.role === 'user')!.content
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
  const machine = await compose(path, catalog.bindings, 2, { load: compositionLoader(catalog, ['openrouter-haiku']) })
  const root = await machine.install(buildComposition([source('assistant', true, ['internal']), source('tutor', true), source('finite'), source('internal')],
    'assistant', ['tutor', 'finite']), ['openrouter-haiku'])
  const exports = machine.installations.find(item => item.root === root)!.installation.exports
  const entry = exports.find(entry => entry.name === 'assistant')!
  return { machine, entry, requests, tutor: exports.find(entry => entry.name === 'tutor')!, finite: exports.find(entry => entry.name === 'finite')! }
}
