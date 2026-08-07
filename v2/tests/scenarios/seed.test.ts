import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadSeed } from '../../composition/seed.ts'
import { fileMachine } from '../../composition/wiring.ts'
import { isRecord } from '../../core/codec.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

test('the stock seed loads identity, instructions, base skills and user tools from files', async () => {
  const seed = await loadSeed()
  assert.match(seed.identity, /You are Berry/)
  assert.deepEqual(seed.prefix.map((entry) => entry.key), [
    'prefix/computer',
    'prefix/evidence',
    'prefix/skills/tool-creation',
  ])
  assert.match(seed.prefix[0]!.text, /Computer workspace/)
  assert.match(seed.prefix[1]!.text, /number actually returned/)
  assert.match(seed.prefix[1]!.text, /preserve the title exactly/)
  assert.match(seed.prefix[1]!.text, /include its URL/)
  assert.match(seed.prefix[2]!.text, /name: tool-creation/)
  assert.match(seed.prefix[2]!.text, /install one binding under `tools\/<name>`/)
  assert.match(seed.prefix[2]!.text, /four phases in order/)
  assert.match(seed.prefix[2]!.text, /sys_ref/)
  assert.match(seed.prefix[2]!.text, /sys_bind/)
  assert.deepEqual(seed.tools.map((tool) => tool.name), ['bash', 'edit_file', 'import_file', 'read_file', 'write_file'])
  assert.ok(seed.tools.every((tool) => tool.body.startsWith('#!')))
})

test('a new Machine boots entirely from a custom seed folder in canonical path order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-v2-seed-'))
  const image = join(root, 'image')
  try {
    await writeSeed(image)
    const seed = await loadSeed(image)
    assert.equal(seed.identity, 'Custom identity\n')
    assert.deepEqual(seed.prefix.map((entry) => entry.key), [
      'prefix/a',
      'prefix/skills/build',
      'prefix/z',
    ])
    assert.deepEqual(seed.tools.map((tool) => tool.name), ['echo'])

    const llm = new CaptureLlm()
    const machine = fileMachine({ root: join(root, 'machine'), llm })
    const head = await machine.boot({
      system: seed.identity,
      prefix: seed.prefix,
      userTools: seed.tools,
      llm: { model: { provider: 'test', model: 'seed' } },
    })
    await machine.run(head)
    assert.ok(llm.context)
    assert.ok(llm.context.messages.some((message) => JSON.stringify(message.content).includes('Custom identity')))
    const names = llm.context.tools.flatMap((tool) => isRecord(tool) && typeof tool.name === 'string' ? [tool.name] : [])
    assert.deepEqual(new Set(names), new Set([
      'echo',
      'sys_bind',
      'sys_close',
      'sys_exec',
      'sys_read',
      'sys_ref',
      'sys_run',
      'sys_send',
      'sys_stdin',
      'sys_stop',
    ]))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a file seed cannot expose Computer-backed user tools without Computer authority', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-v2-seed-capability-'))
  try {
    const seed = await loadSeed()
    const llm = new CaptureLlm()
    const machine = fileMachine({ root, llm, computer: false })
    const head = await machine.boot({
      system: seed.identity,
      prefix: seed.prefix,
      userTools: seed.tools,
      llm: { model: { provider: 'test', model: 'seed' } },
    })
    await machine.run(head)
    const names = llm.context?.tools.flatMap((tool) => isRecord(tool) && typeof tool.name === 'string' ? [tool.name] : []) ?? []
    assert.equal(names.includes('read_file'), false)
    assert.equal(names.includes('bash'), false)
    assert.ok(llm.context?.messages.some((message) => JSON.stringify(message.content).includes('tool-creation')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('seed loading rejects untracked tool files instead of silently changing the image', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-v2-seed-invalid-'))
  try {
    await writeSeed(root)
    await writeFile(join(root, 'tools', 'echo', 'extra.txt'), 'unexpected')
    await assert.rejects(loadSeed(root), (error: unknown) => error instanceof Error && error.message === 'invalid_seed_tool_files')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

class CaptureLlm implements Llm {
  context: LlmContext | undefined

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.context = context
    yield { kind: 'text', text: 'done' }
  }
}

async function writeSeed(root: string): Promise<void> {
  await mkdir(join(root, 'instructions'), { recursive: true })
  await mkdir(join(root, 'skills', 'build'), { recursive: true })
  await mkdir(join(root, 'tools', 'echo'), { recursive: true })
  await writeFile(join(root, 'identity.md'), 'Custom identity\n')
  await writeFile(join(root, 'instructions', 'z.md'), 'Z instruction\n')
  await writeFile(join(root, 'instructions', 'a.md'), 'A instruction\n')
  await writeFile(join(root, 'skills', 'build', 'SKILL.md'), '# Build skill\n')
  await writeFile(join(root, 'tools', 'echo', 'schema.json'), JSON.stringify({
    description: 'Echo one value.',
    input: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    },
  }))
  await writeFile(join(root, 'tools', 'echo', 'main'), '#!/usr/bin/env node\nprocess.stdin.pipe(process.stdout)\n')
}
