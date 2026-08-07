import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { HostComputer } from '../../adapters/computer/host.ts'
import { createMessageBlock } from '../../core/message.ts'
import { headName, provenance, toolName } from '../../core/block.ts'
import { processId } from '../../core/process.ts'

test('HostComputer preserves stdout/stderr bytes and emits exactly one final exit', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-v2-host-'))
  try {
    const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, provenance('machine', {}))
    const call = createMessageBlock({
      role: 'tool_call',
      tool: toolName('sys_exec'),
      input: { at: { block: root.id } },
      targets: { at: root.id },
    }, provenance('llm', {}), root.id)
    const id = processId(headName('root'), call.id)
    const computer = new HostComputer(workspace)
    const process = await computer.exec(
      id,
      new TextEncoder().encode('#!/bin/sh\nprintf out\nprintf err >&2\n'),
      [],
      new AbortController().signal,
    )
    const events = []
    for await (const event of process.events(new AbortController().signal)) events.push(event)

    assert.equal(events.filter((event) => event.kind === 'exit').length, 1)
    assert.equal(events.at(-1)!.kind, 'exit')
    assert.equal(new TextDecoder().decode(events.find((event) => event.kind === 'stdout')!.bytes), 'out')
    assert.equal(new TextDecoder().decode(events.find((event) => event.kind === 'stderr')!.bytes), 'err')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
