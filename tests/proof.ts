/**
 * The proof covenant (spawn.ts / machine.ts): an agent's "done" is a
 * claim; a spawner that armed proof at the birth gets the machine's own
 * check at the death. Carved from the eval tape: a send arm WRITTEN,
 * never run, "done" delivered and believed — the judge failed the work
 * 2/5 after the fact. The covenant moves the judge into the machine: the
 * dying line's last act is a real sys_spawn of its check, the verdict is
 * mail, and a false "done" becomes visible instead of believed.
 * Run by tests/run.ts, standalone with `node tests/proof.ts`.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../adapters/blobs.ts'
import { nodeDefer } from '../adapters/defer.ts'
import { redact } from '../adapters/env.ts'
import { JsonlStore } from '../adapters/jsonl-store.ts'
import { FsRegisterStore } from '../adapters/registers.ts'
import { sha256 } from '../adapters/sha256.ts'
import { ShellPeripheral } from '../adapters/shell.ts'
import { birthOf, closes } from '../core/image.ts'
import { Machine } from '../core/machine.ts'
import type { Context, Model, StepOutput } from '../core/ports.ts'
import { bornTo } from '../core/spawn.ts'
import { Tape } from '../core/tape.ts'
import { call, seedText, until } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-proof-'))

// ── done is a claim; the proof is the machine's own look at the world ───────

// Three births, one covenant each: a worker that DOES the work (its check
// passes), a worker that only SAYS "done" (its check fails — the eval
// tape's lie, now visible at the death), and a worker whose check address
// never resolves (the miss states itself — unchecked must never read as
// checked).
{
  const file = join(dir, 'proof.jsonl')
  const t = new Tape(
    new JsonlStore(file),
    sha256,
    new FsRegisterStore(file + '.regs'),
    new FsBlobStore(file + '.blobs'),
  )
  const phases = new Map<string, StepOutput[]>([
    [
      'go',
      [
        { text: '#!/bin/sh\ntest -f mark-ok.txt', calls: [call('p1', 'sys_ref', { name: 'text/check-ok' })] },
        { text: '#!/bin/sh\ntest -f mark-lie.txt', calls: [call('p2', 'sys_ref', { name: 'text/check-lie' })] },
        { text: 'You are a worker line on the machine.', calls: [call('p3', 'sys_ref', { name: 'text/worker' })] },
        {
          text: '',
          calls: [
            call('p4', 'sys_spawn', {
              at: 'text/worker',
              name: 'w-ok',
              args: 'make the mark',
              tools: '["bash"]',
              proof: 'text/check-ok',
            }),
          ],
        },
        {
          text: '',
          calls: [
            call('p5', 'sys_spawn', { at: 'text/worker', name: 'w-lie', args: 'claim without work', proof: 'text/check-lie' }),
            call('p6', 'sys_spawn', { at: 'text/worker', name: 'w-ghost', args: 'idle', proof: 'text/ghost-check' }),
          ],
        },
        { text: 'armed', calls: [] },
      ],
    ],
    [
      'make the mark',
      [
        { text: '', calls: [call('w1', 'bash', { command: 'touch mark-ok.txt' })] },
        { text: 'done', calls: [] },
      ],
    ],
    ['claim without work', [{ text: 'done', calls: [] }]],
    ['idle', [{ text: 'done', calls: [] }]],
    [
      'reap',
      [
        {
          text: '',
          calls: [
            call('k1', 'sys_kill', { name: 'w-ok' }),
            call('k2', 'sys_kill', { name: 'w-lie' }),
            call('k3', 'sys_kill', { name: 'w-ghost' }),
          ],
        },
        { text: 'reaped', calls: [] },
      ],
    ],
  ])
  const model: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      const q = phases.get(text)
      if (q?.length) return q.shift()!
      return { text: 'noted', calls: [] }
    },
  }
  const m = new Machine({
    tape: t,
    model,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  m.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const s of ['sys_ref', 'sys_spawn', 'sys_kill'])
    m.root.append('set', { key: `tools/${s}`, value: { description: s } }, 'core')
  const bash = m.root.append('assistant', seedText('tools/bash'), 'berry')
  m.root.append('ref', { name: 'text/bash', at: bash.hash }, 'berry')
  m.root.append(
    'set',
    { key: 'tools/bash', value: { description: 'run a command', params: { command: 'the command' } }, at: 'text/bash' },
    'berry',
  )
  m.root.append('user', 'go', 'user')
  await m.turn()

  const res = (id: string) => t.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === id)!

  // The covenant is stated at the birth — the one ack the spawner reads.
  assert.match(
    String((res('p4').payload as any).output),
    /its proof is armed: at its death the machine runs "text\/check-ok"/,
    'the birth ack states the covenant',
  )
  // The birth certificate carries it — the death and a resumed crash
  // alike read it back through the one reader every birth answers to.
  assert.equal(bornTo(t, birthOf(t, 'w-ok')!).proof, 'text/check-ok', 'bornTo reads the covenant')

  // The workers answer their openings and deliver.
  await until(
    () => ['w-ok', 'w-lie', 'w-ghost'].every((n) => t.blocks.some((b) => b.type === 'user' && b.by === n)),
    'the workers deliver their claims',
  )
  await m.settled()

  // The reap: each closing runs its check; no closing is ever gated.
  m.root.append('user', 'reap', 'user')
  await m.turn()

  const said = (b: { payload: unknown }) =>
    typeof b.payload === 'string' ? b.payload : String((b.payload as any)?.head ?? '')

  // The TRUE done survives its check: the verdict delivers as a process
  // exit wearing the proof's name.
  await until(
    () => t.blocks.some((b) => b.type === 'user' && b.by === 'w-ok.proof' && said(b).startsWith('[process w-ok.proof done]')),
    'the true done survives its check',
  )
  // The FALSE done fails it: the eval tape's lie, visible at the death.
  await until(
    () => t.blocks.some((b) => b.type === 'user' && b.by === 'w-lie.proof' && /\[process w-lie\.proof fault\]/.test(said(b))),
    'the false done fails its check — the lie is visible, not believed',
  )
  // The unresolvable check states its own absence — unchecked never
  // reads as checked.
  await until(
    () =>
      t.blocks.some(
        (b) => b.type === 'user' && b.by === 'core' && said(b).startsWith('[proof of w-ghost] the proof at "text/ghost-check" did not run'),
      ),
    'a check that cannot run says so',
  )
  await m.settled()

  // The dying line's LAST ACT is the check — a real call block by 'core',
  // authored onto the dying line: the record resume() re-runs by.
  assert.ok(
    t.blocks.some(
      (b) => b.type === 'call' && b.by === 'core' && (b.payload as any)?.name === 'sys_spawn' && String((b.payload as any)?.args).includes('text/check-ok'),
    ),
    'the proof spawn is tape content — a real call block by core',
  )
  // The closings all landed — a failing or missing check gates nothing.
  for (const n of ['w-ok', 'w-lie', 'w-ghost']) {
    assert.ok(!t.heads.has(n), `${n} closed`)
    assert.ok(t.blocks.some((b) => closes(b) === n), `${n} signed its closing`)
  }
  assert.equal(t.leash.size, 0, 'every check exited and cleared its leash')
}

rmSync(dir, { recursive: true, force: true })
