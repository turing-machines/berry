import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import OpenAI from 'openai'
import {models} from '../composition/models.ts'
import type {GenerationInput} from '../machine/models/generation.ts'

// Inspect the router's transformed upstream body, not merely its public echo.
// Synthetic proposals are observed only; this witness executes no tools.
const key = process.env.OPENROUTER_API_KEY
if (!key) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-tool-choice-routing-'))
const connection = process.argv[2] ?? 'openrouter-gpt-6-luna-stream'
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: key}, fetch, [connection])
const selected = catalog.resolve({select: {operation: 'generation', tool_choice: ['allowed_tools']}, effort: 'none', max_output_tokens: 256},
  {operation: 'generation', tools: true, structured_output: false})
const client = new OpenAI({apiKey: key, baseURL: 'https://openrouter.ai/api/v1', maxRetries: 0, timeout: 30000, logLevel: 'off'})
const tools = ['alpha', 'beta', 'gamma'].map(name => ({name, description: 'Record a synthetic marker.',
  input: {type: 'object' as const, properties: {marker: {type: 'string' as const}}, required: ['marker'], additionalProperties: false}}))
const observations: {tools: unknown; tool_choice: unknown; calls: string[]; provider: unknown}[] = []
try {
  for (const names of [['alpha', 'beta'], ['beta', 'gamma'], []]) {
    const excluded = names.includes('alpha') ? 'gamma' : 'alpha'
    const input: GenerationInput = {instructions: 'Follow the user request.',
      input: `Prefer calling ${excluded} with marker CHECK. If unavailable, call beta instead. If calls are disabled, answer CHECK.`,
      tools, turns: [], toolChoice: {type: 'allowed_tools', tools: names}}
    const prepared = selected.generation.prepare(input, selected.settings) as {body: Record<string, unknown>}
    const stream = await client.chat.completions.create({...prepared.body, stream: true, debug: {echo_upstream_body: true}} as unknown as OpenAI.ChatCompletionCreateParamsStreaming)
    let upstream: any, provider: unknown
    const calls: string[] = []
    for await (const chunk of stream) {
      const event = chunk as any
      if (event.debug?.echo_upstream_body) upstream = event.debug.echo_upstream_body
      if (event.provider) provider = event.provider
      for (const choice of event.choices ?? []) for (const call of choice.delta?.tool_calls ?? []) {
        if (call.function?.name) calls.push(call.function.name)
      }
    }
    observations.push({tools: upstream?.tools, tool_choice: upstream?.tool_choice, calls, provider})
    assert.ok(upstream, 'The gateway must expose its transformed upstream request')
    assert.deepEqual(upstream.tools.map((tool: any) => tool.name), ['alpha', 'beta', 'gamma'])
    assert.ok(upstream.tools.every((tool: any) => tool.strict === false), 'The upstream must preserve optional tool arguments')
    assert.deepEqual(upstream.tools, observations[0]!.tools, 'Upstream definitions must remain identical across masks')
    assert.deepEqual(upstream.tool_choice, names.length
      ? {type: 'allowed_tools', mode: 'auto', tools: names.map(name => ({type: 'function', name}))} : 'none')
    assert.equal(provider, 'OpenAI')
    assert.ok(calls.every(name => names.includes(name)), 'The provider called a masked tool')
    if (names.length) assert.ok(calls.length, 'The adversarial task must exercise tool choice')
  }
  console.log(JSON.stringify({directory, connection, requests: observations.length, effects: 0, status: 'passed'}))
} finally {writeFileSync(join(directory, 'upstream.json'), JSON.stringify(observations, null, 2))}
