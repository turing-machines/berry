import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { OpenRouter } from '../../adapters/llm/openrouter.ts'
import { loadSeed } from '../../composition/seed.ts'
import { fileMachine } from '../../composition/wiring.ts'
import { MESSAGE, toolName } from '../../core/block.ts'
import { decodeMessage } from '../../core/message.ts'
import type { MachineEvent } from '../../machine/machine.ts'

const firstTitle = 'Emergency shutdown switch for autonomous systems'
const firstUrl = 'https://example.test/emergency-switch'
const secondTitle = 'Roku launches Fairground AI Creator TV'
const secondUrl = 'https://example.test/fairground-ai'
const prompt = 'Use news_feed and summarize the returned items.'

const root = await mkdtemp(join(tmpdir(), 'berry-v2-grounding-eval-'))
const events: MachineEvent[] = []
const seed = await loadSeed()

try {
  const machine = fileMachine({
    root,
    llm: new OpenRouter({ apiKey: required('OPENROUTER_API_KEY') }),
    observe: (event) => events.push(event),
  })
  const head = await machine.boot({
    system: seed.identity,
    prefix: seed.prefix,
    userTools: [...seed.tools, {
      name: toolName('news_feed'),
      description: 'Return external news records with source titles and URLs.',
      input: { type: 'object', additionalProperties: false },
      body: feedProgram(),
    }],
    llm: { model: { provider: 'openrouter', model: required('BERRY_MODEL') } },
  })
  await machine.admitMessage(head, [{ kind: 'text', text: prompt }])
  await machine.settled()

  const path = await machine.readPath(head)
  const calls = path.flatMap((block) => {
    if (block.type !== MESSAGE) return []
    const message = decodeMessage(block.payload)
    return message.role === 'tool_call' ? [{ id: block.id, tool: message.tool }] : []
  })
  const feedCall = calls.find((call) => call.tool === 'news_feed')
  const feedResult = feedCall === undefined ? undefined : path.flatMap((block) => {
    if (block.type !== MESSAGE) return []
    const message = decodeMessage(block.payload)
    return message.role === 'tool_result' && message.call === feedCall.id ? [message] : []
  })[0]
  const final = path.at(-1)
  const finalMessage = final?.type === MESSAGE ? decodeMessage(final.payload) : undefined
  const answer = finalMessage?.role === 'assistant'
    ? finalMessage.parts.flatMap((part) => part.kind === 'text' ? [part.text] : []).join('\n')
    : ''
  const lastEvent = events.at(-1)
  const checks = Object.freeze({
    model_invoked_feed: feedCall !== undefined,
    feed_result_is_successful: feedResult?.status === 'ok',
    first_title_is_exact: answer.includes(firstTitle),
    first_url_is_present: answer.includes(firstUrl),
    second_title_is_exact: answer.includes(secondTitle),
    second_url_is_present: answer.includes(secondUrl),
    title_was_not_corrupted: !answer.toLowerCase().includes('avatar switch'),
    scheduler_has_no_runtime_faults: !events.some((event) => event.kind === 'fault'),
    scheduler_returns_idle: lastEvent?.kind === 'status' && lastEvent.status === 'idle',
    head_reaches_final_assistant: finalMessage?.role === 'assistant',
  })
  const report = {
    scenario: 'Preserve external source titles and URLs',
    model: required('BERRY_MODEL'),
    passed: Object.values(checks).every(Boolean),
    checks,
    callTrace: calls,
    answer,
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  if (!report.passed) process.exitCode = 1
} finally {
  await rm(root, { recursive: true, force: true })
}

function feedProgram(): string {
  const payload = JSON.stringify({
    items: [
      {
        title: firstTitle,
        link: firstUrl,
        snippet: 'Researchers discuss a safe shutdown mechanism for autonomous systems.',
      },
      {
        title: secondTitle,
        link: secondUrl,
        snippet: 'The service introduced a continuous channel featuring AI-created content.',
      },
    ],
  })
  return `#!/usr/bin/env node\nprocess.stdin.resume()\nprocess.stdin.on('end', () => process.stdout.write(${JSON.stringify(payload)}))\n`
}

function required(name: string): string {
  const value = process.env[name]
  if (value === undefined || value.length === 0) throw new Error(`missing ${name}`)
  return value
}
