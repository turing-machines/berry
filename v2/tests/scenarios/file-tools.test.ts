import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { loadSeed } from '../../composition/seed.ts'
import { fileMachine } from '../../composition/wiring.ts'
import { BLOB, MESSAGE, PROCESS, decodeBlobRecord, refName, toolName } from '../../core/block.ts'
import { foldBindings } from '../../core/binding.ts'
import { projectTools } from '../../core/binding-view.ts'
import { decodeMessage } from '../../core/message.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

test('boot-seeded file user tools work through the real Computer path', async () => {
  const root = await mkdtemp(join(process.cwd(), '.berry-v2-file-tools-'))
  try {
    const seed = await loadSeed()
    const llm = new FileToolLlm()
    const machine = fileMachine({ root, llm })
    const head = await machine.boot({
      llm: { model: { provider: 'test', model: 'files' } },
      system: seed.identity,
      userTools: seed.tools,
    })
    await machine.run(head)

    const path = await machine.readPath(head)
    const bindings = foldBindings(path, (id) => path.find((block) => block.id === id))
    const names = projectTools(bindings).bindings.flatMap((entry) => entry.kind === 'user' ? [entry.tool.name] : [])
    assert.deepEqual(names, ['bash', 'edit_file', 'import_file', 'read_file', 'write_file'])
    const calls = path.flatMap((block) => {
      if (block.type !== MESSAGE || block.provenance.kind !== 'llm') return []
      const message = decodeMessage(block.payload)
      return message.role === 'tool_call' ? [{ id: block.id, name: message.tool }] : []
    })
    assert.deepEqual(calls.map((call) => call.name), [
      'write_file', 'read_file', 'edit_file', 'write_file', 'edit_file', 'edit_file', 'bash',
    ])
    const results = path.flatMap((block) => {
      if (block.type !== MESSAGE) return []
      const message = decodeMessage(block.payload)
      return message.role === 'tool_result' && calls.some((call) => call.id === message.call) ? [message] : []
    })
    assert.equal(results.length, 7)
    assert.deepEqual(results.map((result) => result.status === 'ok' ? 'ok' : result.fault.code), [
      'ok', 'ok', 'ok', 'ok', 'ok', 'user_process_failed', 'ok',
    ])
    assert.equal(await readFile(join(root, 'workspace', 'notes.txt'), 'utf8'), 'alpha\ngamma\n')
    assert.equal(await readFile(join(root, 'workspace', 'script.py'), 'utf8'), 'def value():\n    return 2\n')
    assert.ok(llm.contexts.some((context) => JSON.stringify(context).includes('1\\talpha')))
    assert.ok(llm.contexts.some((context) => JSON.stringify(context).includes('trailing-whitespace-insensitive')))
    assert.ok(results[5]?.status !== 'ok' && (results[5]?.parts?.length ?? 0) > 0)
    assert.ok(llm.contexts.some((context) => JSON.stringify(context).includes('Python syntax error')))
    assert.ok(llm.contexts.some((context) => JSON.stringify(context).includes('bash-ok')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('file tool seeding migrates untouched stores and preserves a later clear', async () => {
  const root = await mkdtemp(join(process.cwd(), '.berry-v2-file-seed-'))
  try {
    const seed = await loadSeed()
    const machine = fileMachine({ root, llm: new ClearToolLlm() })
    const head = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'files' } } })
    const retired = {
      name: toolName('retired'),
      description: 'A seed tool removed by the next image.',
      input: { type: 'object' },
      body: '#!/bin/sh\nprintf retired',
    } as const
    assert.deepEqual(await machine.seedTools(head, [...seed.tools, retired]), ['bash', 'edit_file', 'import_file', 'read_file', 'write_file', 'retired'])
    assert.deepEqual(await machine.seedTools(head, seed.tools), [])
    assert.deepEqual(await machine.seedTools(head, seed.tools), [])

    await machine.run(head)
    assert.deepEqual(await machine.seedTools(head, seed.tools), [])
    const path = await machine.readPath(head)
    const bindings = foldBindings(path, (id) => path.find((block) => block.id === id))
    const names = projectTools(bindings).bindings.flatMap((entry) => entry.kind === 'user' ? [entry.tool.name] : [])
    assert.deepEqual(names, ['bash', 'edit_file', 'import_file', 'write_file'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a workspace implementation can be captured as a blob, named, bound and invoked', async () => {
  const root = await mkdtemp(join(process.cwd(), '.berry-v2-load-tool-'))
  const source = '#!/bin/sh\ncat >/dev/null\nprintf loaded-ok\n'
  try {
    const seed = await loadSeed()
    const llm = new ImportToolLlm(source)
    const machine = fileMachine({ root, llm })
    const head = await machine.boot({
      llm: { model: { provider: 'test', model: 'load-tool' } },
      system: seed.identity,
      userTools: seed.tools,
    })
    await machine.run(head)

    const path = await machine.readPath(head)
    const snapshot = await machine.records.snapshot()
    const named = await machine.records.getRef(snapshot, refName('code/loaded'))
    assert.ok(named)
    const implementation = await machine.records.getBlock(snapshot, named.block)
    assert.equal(implementation?.type, BLOB)
    const descriptor = decodeBlobRecord(implementation!.payload)
    assert.deepEqual(await machine.blobs.get(descriptor.blob), new TextEncoder().encode(source))

    const imported = path.find((block) => {
      if (block.type !== MESSAGE) return false
      const message = decodeMessage(block.payload)
      if (message.role !== 'tool_result' || message.status !== 'ok' || !Array.isArray(message.parts)) return false
      return message.parts.some((part) => part.kind === 'block' && part.block === implementation.id)
    })
    assert.ok(imported, 'import result does not reference the blob directly')
    const audit = await Promise.all(imported.parents.slice(1).map((id) => machine.records.getBlock(snapshot, id)))
    assert.ok(audit.some((block) => block?.type === PROCESS), 'import result lost its process audit parent')

    const bindings = foldBindings(path, (id) => path.find((block) => block.id === id))
    const names = projectTools(bindings).bindings.flatMap((entry) => entry.kind === 'user' ? [entry.tool.name] : [])
    assert.ok(names.includes(toolName('loaded')))
    assert.deepEqual(llm.calls, ['write_file', 'import_file', 'sys_ref', 'sys_bind', 'loaded'])
    assert.ok(llm.contexts.some((context) => JSON.stringify(context).includes('loaded-ok')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

class FileToolLlm implements Llm {
  readonly contexts: LlmContext[] = []
  private pass = 0

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.contexts.push(context)
    this.pass += 1
    if (this.pass === 1) {
      yield* call('write', 'write_file', { file: 'notes.txt', content: 'alpha\nbeta\n' })
      return
    }
    if (this.pass === 2) {
      yield* call('read', 'read_file', { file: 'notes.txt' })
      return
    }
    if (this.pass === 3) {
      yield* call('edit', 'edit_file', { file: 'notes.txt', old: 'beta', new: 'gamma' })
      return
    }
    if (this.pass === 4) {
      yield* call('write-python', 'write_file', { file: 'script.py', content: 'def value():   \n    return 1\n' })
      return
    }
    if (this.pass === 5) {
      yield* call('edit-python-whitespace', 'edit_file', {
        file: 'script.py', old: 'def value():\n    return 1', new: 'def value():\n    return 2',
      })
      return
    }
    if (this.pass === 6) {
      yield* call('edit-python-invalid', 'edit_file', { file: 'script.py', old: 'return 2', new: 'return (' })
      return
    }
    if (this.pass === 7) {
      yield* call('bash', 'bash', { command: 'python3 -m py_compile script.py && printf bash-ok' })
      return
    }
    yield { kind: 'text', text: 'done' }
  }
}

class ClearToolLlm implements Llm {
  private pass = 0

  async *generate(): AsyncIterable<LlmEvent> {
    this.pass += 1
    if (this.pass === 1) {
      yield* call('clear-read', 'sys_bind', { key: 'tools/read_file', value: null })
      return
    }
    yield { kind: 'text', text: 'done' }
  }
}

class ImportToolLlm implements Llm {
  readonly contexts: LlmContext[] = []
  readonly calls: string[] = []
  private pass = 0
  private readonly source: string

  constructor(source: string) {
    this.source = source
  }

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.contexts.push(context)
    this.pass += 1
    if (this.pass === 1) return yield* this.call('write', 'write_file', { file: 'loaded', content: this.source })
    if (this.pass === 2) return yield* this.call('import', 'import_file', { file: 'loaded' })
    if (this.pass === 3) {
      const block = findBlob(context)
      assert.ok(block, 'import_file did not expose a direct blob block')
      return yield* this.call('ref', 'sys_ref', { name: 'code/loaded', at: { block } })
    }
    if (this.pass === 4) {
      return yield* this.call('bind', 'sys_bind', {
        key: 'tools/loaded',
        value: { description: 'Return a marker.', input: { type: 'object', additionalProperties: false } },
        at: { ref: 'code/loaded' },
      })
    }
    if (this.pass === 5) return yield* this.call('invoke', 'loaded', {})
    yield { kind: 'text', text: 'done' }
  }

  private *call(id: string, name: string, input: unknown): Iterable<LlmEvent> {
    this.calls.push(name)
    yield* call(id, name, input)
  }
}

function findBlob(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined
  if (!Array.isArray(value)) {
    const record = value as Record<string, unknown>
    if (record.kind === 'block' && record.type === 'blob' && typeof record.block === 'string') return record.block
    for (const nested of Object.values(record)) {
      const found = findBlob(nested)
      if (found !== undefined) return found
    }
    return undefined
  }
  for (const nested of value) {
    const found = findBlob(nested)
    if (found !== undefined) return found
  }
  return undefined
}

function* call(id: string, name: string, input: unknown): Iterable<LlmEvent> {
  yield { kind: 'tool_start', id, name }
  yield { kind: 'tool_input', id, fragment: JSON.stringify(input) }
  yield { kind: 'tool_end', id }
}
