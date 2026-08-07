import assert from 'node:assert/strict'
import test from 'node:test'

import { projectExecution, projectText } from '../../aci/program.ts'
import { provenance } from '../../core/block.ts'
import { createMessageBlock } from '../../core/message.ts'

test('ACI projects raw and singly fenced shebang content with optional prose to the same program', () => {
  const source = '#!/usr/bin/env python3\nprint("ok")\n'
  assert.deepEqual(projectText(source), { kind: 'computer', text: source })
  assert.deepEqual(projectText(`\n\`\`\`python\n${source}\`\`\`\n`), { kind: 'computer', text: source })
  assert.deepEqual(projectText(`~~~python\n${source}~~~`), { kind: 'computer', text: source })
  assert.deepEqual(projectText(`Here is the implementation:\n\n\`\`\`python\n${source}\`\`\`\nReady to bind.`), {
    kind: 'computer', text: source,
  })
})

test('program projection never rewrites the immutable assistant block', () => {
  const text = '```python\n#!/usr/bin/env python3\nprint("ok")\n```'
  const block = createMessageBlock({ role: 'assistant', parts: [{ kind: 'text', text }] }, provenance('llm', {}))
  const before = JSON.stringify(block)
  assert.equal(projectExecution(block).kind, 'computer')
  assert.equal(JSON.stringify(block), before)
  assert.equal((block.payload as { parts: Array<{ text: string }> }).parts[0]!.text, text)
})

test('ACI rejects an unterminated or multiply closed shebang fence', () => {
  assert.deepEqual(projectText('```python\n#!/bin/sh\nprintf ok'), {
    kind: 'invalid', fault: { code: 'malformed_program' },
  })
  assert.deepEqual(projectText('```sh\n#!/bin/sh\n```\n```'), {
    kind: 'invalid', fault: { code: 'malformed_program' },
  })
  assert.deepEqual(projectText('```sh\n#!/bin/sh\nprintf one\n```\n```sh\n#!/bin/sh\nprintf two\n```'), {
    kind: 'invalid', fault: { code: 'malformed_program' },
  })
})

test('ordinary prose and fenced text without a shebang remain LLM content', () => {
  assert.deepEqual(projectText('Explain this:\n```sh\nprintf ok\n```'), { kind: 'llm' })
  assert.deepEqual(projectText('```python\nprint("prompt example")\n```'), { kind: 'llm' })
})
