/**
 * Routing and the owed re-land (delivery.ts): a route must earn a turn,
 * store weather cannot lose a delivery, and the envelope tells the truth.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/delivery.ts`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../adapters/blobs.ts'
import { nodeDefer } from '../adapters/defer.ts'
import { JsonlStore } from '../adapters/jsonl-store.ts'
import { FsRegisterStore } from '../adapters/registers.ts'
import { sha256 } from '../adapters/sha256.ts'
import { ShellPeripheral } from '../adapters/shell.ts'
import { Machine } from '../core/machine.ts'
import { redact } from '../adapters/env.ts'
import type { Model, Context, StepOutput } from '../core/ports.ts'
import { Tape } from '../core/tape.ts'
import { call, script, until } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-delivery-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

// ── a route must be able to earn a turn: no reply is buried in a grave ──────

// A spawner ends itself while its child still works. The child's reply
// routes to the spawner — but a CLOSING line can never earn a turn: a
// quote landed there would lie buried, never read, never rerouted. The
// law says a dead target falls back to the root — and closing IS dead as
// a route, whichever side of the race the delivery lands on.
{
  const gfile = join(dir, 'grave.jsonl')
  const gt = new Tape(
    new JsonlStore(gfile),
    sha256,
    new FsRegisterStore(gfile + '.regs'),
    new FsBlobStore(gfile + '.blobs'),
  )
  const gmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are aa'))
        return {
          text: '',
          calls: [
            call('ga1', 'sys_spawn', { at: 'agent/bee', name: 'bee' }),
            // Death only by NAME — aa ends itself explicitly.
            call('ga2', 'sys_kill', { name: 'aa' }),
          ],
        }
      if (ctx.system.startsWith('You are bee')) {
        // Deterministic race arm: bee replies only once aa's gesture is
        // on the tape — the delivery meets a CLOSING (or closed) route.
        await until(
          () => gt.blocks.some((b) => b.type === 'result' && b.payload?.id === 'ga2'),
          "aa's gesture lands",
        )
        return { text: 'bee-done', calls: [] }
      }
      if (!ctx.messages.some((m) => m.role === 'result'))
        return { text: '', calls: [call('gs1', 'sys_spawn', { at: 'agent/aa', name: 'aa' })] }
      return { text: 'noted', calls: [] }
    },
  }
  const gm = new Machine({
    tape: gt,
    model: gmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  gm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  gm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  gm.root.append('set', { key: 'tools/sys_kill', value: { description: 'end' } }, 'berry')
  const aat = gm.root.append('assistant', 'You are aa. Spawn bee, then end yourself.', 'berry')
  gm.root.append('ref', { name: 'agent/aa', at: aat.hash }, 'berry')
  const beet = gm.root.append('assistant', 'You are bee. Say one word.', 'berry')
  gm.root.append('ref', { name: 'agent/bee', at: beet.hash }, 'berry')
  gm.root.append('user', 'go', 'user')
  await gm.wake()
  await until(
    () => !gt.heads.has('aa') && gt.blocks.some((b) => b.type === 'user' && b.by === 'bee'),
    'aa closes and bee delivers',
  )
  await gm.settled()
  const beeDelivery = gt.blocks.filter((b) => b.type === 'user' && b.by === 'bee')
  assert.equal(beeDelivery.length, 1, "bee's reply delivers exactly once")
  assert.ok(
    [...gt.trajectory(gt.heads.get('berry'))].some((b) => b.hash === beeDelivery[0]!.hash),
    "the reply fell back to the root — a closing spawner is dead as a route",
  )
  const aaTip = gt.names.get('aa')!
  assert.ok(
    ![...gt.trajectory(aaTip)].some((b) => b.type === 'user' && b.by === 'bee'),
    'nothing lies buried in the grave — the closed line carries no unread quote',
  )
}

// ── the store's weather cannot lose a delivery: the port re-lands it ────────

// The reply lives on its line; the QUOTE that routes it exists nowhere
// else. A store refusing the quote merge used to drop the routing
// silently — the one crack where a reply could vanish while the machine
// lived. Now the port owes the re-land: fault-injected refusals (twice),
// then the weather turns and the delivery arrives whole, once.
{
  const lfile = join(dir, 'reland.jsonl')
  const lt = new Tape(
    new JsonlStore(lfile),
    sha256,
    new FsRegisterStore(lfile + '.regs'),
    new FsBlobStore(lfile + '.blobs'),
  )
  const lmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are echoer')) return { text: 'hello-from-echoer', calls: [] }
      if (!ctx.messages.some((m) => m.role === 'result'))
        return { text: '', calls: [call('ls1', 'sys_spawn', { at: 'agent/echoer', name: 'echoer' })] }
      return { text: 'noted', calls: [] }
    },
  }
  const lm = new Machine({
    tape: lt,
    model: lmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { rewake: 100 },
  })
  lm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  lm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  const et2 = lm.root.append('assistant', 'You are echoer. Say one word.', 'berry')
  lm.root.append('ref', { name: 'agent/echoer', at: et2.hash }, 'berry')
  lm.root.append('user', 'go', 'user')
  // Fault injection at the port: the store refuses exactly the delivery
  // quote — twice — then recovers. Everything else writes clean.
  const realAppend = lt.append.bind(lt)
  let refusals = 2
  ;(lt as { append: typeof lt.append }).append = (type, payload, by, parents) => {
    if (
      refusals > 0 &&
      type === 'user' &&
      payload !== null &&
      typeof payload === 'object' &&
      'head' in (payload as Record<string, unknown>)
    ) {
      refusals--
      throw new Error('store: refused the write')
    }
    return realAppend(type, payload, by, parents)
  }
  await lm.wake()
  await until(
    () => lt.blocks.some((b) => b.type === 'user' && b.by === 'echoer'),
    'the delivery re-lands once the weather turns',
  )
  await lm.settled()
  assert.equal(refusals, 0, 'the store refused twice before recovering — the weather was real')
  const landed = lt.blocks.filter((b) => b.type === 'user' && b.by === 'echoer')
  assert.equal(landed.length, 1, 'the reply re-lands whole, exactly once')
  assert.equal(
    String(lt.get(landed[0]!.parents[1]!)!.payload),
    'hello-from-echoer',
    'the quote still names the reply — the routing was owed, never dropped',
  )
}

// ── the envelope tells the truth: between turns a stepped line WAITS ────────

// The stalled-researcher tape: a worker announced its next steps, ended
// its turn, and the spawner said "waiting for the agent" — waiting for
// background work no machine runs. Work not listed as running is NOT
// running (the voice's law), completed for the delivery channel; the
// turn's faults ride the same envelope (the job tally's law, completed
// for turn deliveries) — the spawner sees the stall AND the breakage in
// the one line it actually reads.
{
  const wfile = join(dir, 'waits.jsonl')
  const wt = new Tape(
    new JsonlStore(wfile),
    sha256,
    new FsRegisterStore(wfile + '.regs'),
    new FsBlobStore(wfile + '.blobs'),
  )
  const wScript = script([
    { text: '', calls: [call('ws1', 'sys_spawn', { at: 'agent/stitcher', name: 'stitcher' })] },
    { text: 'spawned', calls: [] },
    { text: 'noted', calls: [] },
  ])
  let wstep = 0
  const wmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are the stitcher')) {
        wstep++
        return wstep === 1
          ? { text: '', calls: [call('wf1', 'sys_ref', { name: 'nope', at: 'no/such/address' })] }
          : { text: 'stitched one — next I will keep stitching', calls: [] }
      }
      return wScript()
    },
  }
  const wm = new Machine({
    tape: wt,
    model: wmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  wm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  wm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  wm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'berry')
  const wprompt = wm.root.append('assistant', 'You are the stitcher. Stitch.', 'berry')
  wm.root.append('ref', { name: 'agent/stitcher', at: wprompt.hash }, 'berry')
  wm.root.append('user', 'spawn the stitcher', 'user')
  await wm.wake()
  await until(
    () => wt.blocks.some((b) => b.type === 'assistant' && b.payload === 'noted'),
    'the spawner answers the delivery',
  )
  const wdel = wt.blocks.find((b) => b.type === 'user' && b.by === 'stitcher')!
  assert.equal(
    wdel.payload.head,
    '[stitcher — 1 call faulted this turn; the line WAITS: it acts again only when input lands on it]',
    'the envelope carries the stall truth and the turn tally in the one line the spawner reads',
  )
  assert.ok(wt.heads.has('stitcher'), 'the line indeed lives on — the truth was about waiting, not death')
}


rmSync(dir, { recursive: true, force: true })
