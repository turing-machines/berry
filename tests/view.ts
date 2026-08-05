/**
 * The window and the focus (window.ts, focus.ts): the quote invariant, the
 * fresh exchange reads whole, and the byte budget bounds materialization.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/view.ts`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../adapters/blobs.ts'
import { nodeDefer } from '../adapters/defer.ts'
import { JsonlStore } from '../adapters/jsonl-store.ts'
import { sha256 } from '../adapters/sha256.ts'
import { ShellPeripheral } from '../adapters/shell.ts'
import { Machine } from '../core/machine.ts'
import { redact } from '../adapters/env.ts'
import { messages } from '../core/aci/window.ts'
import { BUDGETS } from '../core/budgets.ts'
import type { Model, Context, StepOutput } from '../core/ports.ts'
import { Line, Tape } from '../core/tape.ts'
import { call, script } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-view-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

// ── the quote invariant: omit the copy ONLY when the tip provably speaks it ──

// A prose call whose model says NOTHING leaves its tip at the seed; a
// blind quote there would echo the args back as the answer. The machine
// omits the inline copy only when the tip's spoken text IS the reply.
{
  const qfile = join(dir, 'quote.jsonl')
  const qt = new Tape(
    new JsonlStore(qfile),
    sha256,
    undefined,
    new FsBlobStore(qfile + '.blobs'),
  )
  const muteScript = script([
    { text: '', calls: [call('mu1', 'mute', {})] },
    { text: 'the mute returned', calls: [] },
  ])
  const qmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are mute')) return { text: '', calls: [] }
      return muteScript()
    },
  }
  const qm = new Machine({
    tape: qt,
    model: qmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  const mtext = qm.root.append('assistant', 'You are mute. Say nothing.', 'berry')
  qm.root.append('ref', { name: 'text/mute', at: mtext.hash }, 'berry')
  qm.root.append(
    'set',
    { key: 'tools/mute', value: { description: 'says nothing' }, at: 'text/mute' },
    'berry',
  )
  qm.root.append('user', 'go quiet', 'user')
  await qm.turn()
  const mu = qt.blocks.find((b) => b.type === 'result' && b.payload.id === 'mu1')!
  assert.equal(mu.parents.length, 2, 'the empty reply still merges its trajectory')
  assert.equal(
    mu.payload.output,
    '(empty)',
    'an unsaid reply stays inline — never a quote of the seed',
  )
}

// ── the current exchange reads whole; history pays the block rent ───────────

// The refetch tape, pinned at the representation: a turn's fresh result
// was clipped to the same 4k however often the model re-ran the call, so
// it fetched one page three times and never saw past the clip. The words
// of the current exchange — since the outside input that opened it — now
// clip only at the window's share; the previous exchange keeps the rent,
// its tail one sys_read away.
{
  const vfile = join(dir, 'fresh.jsonl')
  const vt = new Tape(new JsonlStore(vfile), sha256)
  const vline = new Line(vt, undefined, 'berry')
  vline.append('user', 'old ask', 'user')
  vline.append('call', { id: 'c0', name: 'fetch', args: '{}' }, 'berry')
  vline.append('result', { id: 'c0', name: 'fetch', output: 'x'.repeat(9_000) + 'OLD-TAIL' }, 'berry')
  vline.append('assistant', 'answered the old ask', 'berry')
  vline.append('user', 'new ask', 'user')
  vline.append('call', { id: 'c1', name: 'fetch', args: '{}' }, 'berry')
  vline.append('result', { id: 'c1', name: 'fetch', output: 'y'.repeat(9_000) + 'NEW-TAIL' }, 'berry')
  const win = messages(vt, vline.tip, BUDGETS, undefined, undefined, 'berry')
  const outs = win.filter((m) => m.role === 'result') as Array<{ output: string }>
  assert.ok(
    outs.some((m) => m.output.includes('NEW-TAIL')),
    "the current exchange's result reads whole — nothing to re-fetch",
  )
  const old = outs.find((m) => m.output.startsWith('xxx'))!
  assert.ok(
    !old.output.includes('OLD-TAIL') && /clipped at 4000/.test(old.output),
    'the previous exchange pays the block rent — its tail one sys_read away',
  )
  assert.ok(
    win.some((m) => m.role === 'user' && 'text' in m && m.text === 'old ask'),
    'generosity never starves the window below the exchange',
  )
}

// ── the focus's byte budget: items alone bound nothing ──────────────────────

// A block bigger than the budget stays a text head — and an explicit
// reread that cannot fit SAYS so instead of silently showing nothing.
{
  const yfile = join(dir, 'focus.jsonl')
  const yt = new Tape(new JsonlStore(yfile), sha256, undefined, new FsBlobStore(yfile + '.blobs'))
  writeFileSync(join(work, 'big.txt'), 'B'.repeat(300))
  writeFileSync(join(work, 'tiny.txt'), 'tiny')
  const eyeScript = script([
    {
      text: '',
      calls: [
        call('ey1', 'sys_in', { from: 'big.txt' }),
        call('eyr', 'sys_ref', { name: 'bigdata' }),
        call('ey2', 'sys_in', { from: 'tiny.txt' }),
      ],
    },
    { text: '', calls: [call('ey3', 'sys_read', { at: 'bigdata' })] },
    { text: 'focus-done', calls: [] },
  ])
  const views: Context[] = []
  const ymodel: Model = {
    id: 'scripted',
    modalities: ['text/'],
    async complete(ctx: Context): Promise<StepOutput> {
      views.push(ctx)
      return eyeScript()
    },
  }
  const ym = new Machine({
    tape: yt,
    model: ymodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { mediaBytes: 64 },
  })
  for (const t of ['sys_in', 'sys_ref', 'sys_read'])
    ym.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'berry')
  ym.root.append('user', 'look', 'user')
  await ym.turn()
  const data = (v: Context) => v.messages.filter((m) => m.role === 'data')
  const carried = data(views[1]!).filter((m) => m.bytes)
  assert.equal(carried.length, 1, 'the byte budget caps the focus: only what fits materializes')
  assert.ok(/tiny\.txt/.test(carried[0]!.text), 'freshest-fitting bytes win — the oversized block stays a head')
  const denied = data(views[2]!).find((m) => /beyond the focus's byte budget/.test(m.text))
  assert.ok(denied && !denied.bytes, 'a reread that cannot fit says so — stated, never silent')
  assert.ok(
    data(views[2]!).some((m) => m.bytes),
    'the fitting block still rides beside the denied one',
  )
}


rmSync(dir, { recursive: true, force: true })
