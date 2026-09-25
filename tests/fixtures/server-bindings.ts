import type { Binding } from '../../machine/control/step.ts'

export const ask: Binding = {
  id: 'ask', version: '1',
  definition: { name: 'ask', description: 'Ask for durable input', input: { type: 'object' }, output: { type: 'array', items: { type: 'object' } } },
  port: { input: true, output: true, limits: { messages: 16, bytes: 32_768, pending: 4 } },
  step: ({ state, messages }) => state === null
    ? { state: 'waiting', calls: [], consume: [], wait: true, updates: [
      { kind: 'progress', content: { completed: 1 } }, { kind: 'message', content: 'Which format?' }] }
    : { state: 'done', calls: [], consume: [], consumeMessages: messages.map(message => message.id),
      updates: [{ kind: 'message', content: 'Answer received' }],
      result: { status: 'completed', content: messages.map(message => message.content) } },
}

export const token = 'server-test-owner-token-32-characters'
export const configuration = {
  entry: { target: 'ask', permissions: [] as string[] },
  limits: { calls: 4, steps: 8, concurrency: 2, timeout: 20_000 }, token,
}
