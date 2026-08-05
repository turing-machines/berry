/**
 * The reactive law (machine.ts): one exchange per turn, the drain, the
 * ratification span, silence, the bare gesture, the settlement/urgency
 * split, freshness at landing, the operator cancel, the budget gauge.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/mail.ts`.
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
import { closes } from '../core/image.ts'
import type { Model, Context, StepOutput } from '../core/ports.ts'
import { Line, Tape } from '../core/tape.ts'
import { answered, call, script, until } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-mail-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

// ── mail lands mid-turn: ONE EXCHANGE PER TURN, the arrival is never mail ───

// The dropped-second-ask tape: the user throws a second request into a
// running turn. The step in flight when it lands is STALE — nothing of
// it lands or runs (freshness for the whole step: the countermanded-
// spawn tape ran a forbidden spawn composed blind to a standing
// all-caps ban) — the model re-steps against a view that holds the
// arrival, finishes the first task, and the coverage must NOT cover the
// arrival: a turn answers one exchange, read at its start, so the
// wake's drain earns the arrival its own turn as the newest mail.
// Answered, never silently lost — and never acted on blind.
{
  const mfile = join(dir, 'midturn.jsonl')
  const mtape = new Tape(
    new JsonlStore(mfile),
    sha256,
    new FsRegisterStore(mfile + '.regs'),
    new FsBlobStore(mfile + '.blobs'),
  )
  let mmachine: Machine
  let minjected = false
  const mmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const spoke = (t: string) =>
        ctx.messages.some((m) => m.role === 'assistant' && 'text' in m && m.text === t)
      if (!minjected) {
        // Mid-step, the user throws in a second ask — it lands at the act,
        // between this view and the next. The step this completion feeds
        // is stale: 'working' and its call must never land.
        minjected = true
        mmachine.root.append('user', 'task two', 'user')
        return { text: 'working', calls: [{ id: 'w1', tool: 'sys_ref', args: JSON.stringify({ name: 'work-1' }) }] }
      }
      if (!spoke('did the first')) return { text: 'did the first', calls: [] } // finishes AROUND the new ask
      return { text: 'did the second', calls: [] } // the drain's turn answers the restated mail
    },
  }
  mmachine = new Machine({
    tape: mtape,
    model: mmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  mmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  mmachine.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  mmachine.root.append('user', 'task one', 'user')
  await mmachine.turn()
  // The stale step is WHOLLY discarded: its narration never landed, its
  // call never ran — the machine executes nothing composed blind to a
  // standing outside word.
  assert.ok(
    !mtape.blocks.some((b) => b.type === 'assistant' && b.payload === 'working'),
    'the stale step lands no words',
  )
  assert.ok(
    !mtape.blocks.some((b) => b.type === 'call' && (b.payload as any)?.id === 'w1'),
    'the stale step runs no calls — an act never outruns a word it has not seen',
  )
  const ask2 = mtape.blocks.find((b) => b.type === 'user' && b.payload === 'task two')!
  const sawAt = mtape.indexOf(mtape.coverageOf('berry')!)!
  assert.ok(
    sawAt < mtape.indexOf(ask2.hash)!,
    'the coverage stops below the mid-turn arrival — scrolled-by mail is not covered',
  )
  await mmachine.wake() // the wake the port queued at the arrival
  const second = [...mtape.trajectory(mtape.heads.get('berry'))].find(
    (b) => b.type === 'assistant' && b.payload === 'did the second',
  )
  assert.ok(second, 'the drain earns the thrown-in ask its own turn — nothing is ever dropped')
  const q2 = mtape.blocks.length
  await mmachine.wake()
  assert.equal(mtape.blocks.length, q2, 'and the follow-up covered it — a third wake is a no-op')
}

// ── the dropped-fetch tape: silence defers, the drain restates, none lost ───

// One to one from a live tape. Ask one lands; the turn runs a call and
// dies into an EMPTY reply (a flaky processor) — silence must DEFER the
// ask, never cover it. Ask two lands; the wake's drain gives ask one a
// turn first, restated as [mail] under the newer ask (the interrupt
// carries its vector), then ask two its own turn as the newest mail.
// Then the ratification half: a mid-turn arrival the model already
// folded into its reply earns a turn that ends in silence — the coverage
// advances over it and NOTHING lands: no double answer.
{
  const bfile = join(dir, 'exchange.jsonl')
  const btape = new Tape(
    new JsonlStore(bfile),
    sha256,
    new FsRegisterStore(bfile + '.regs'),
    new FsBlobStore(bfile + '.blobs'),
  )
  let bmachine: Machine
  const answers = new Map([
    ['task one', 'did the first'],
    ['task two', 'did the second'],
  ])
  let flaked = false
  let folded = false
  let ratifyVector = ''
  const bmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (!flaked) {
        if (!ctx.messages.some((m) => m.role === 'result'))
          return {
            text: '',
            calls: [
              { id: 'p1', tool: 'sys_ref', args: JSON.stringify({ name: 'probe', at: 'system/berry' }) },
            ],
          }
        flaked = true
        return { text: '', calls: [] } // the flaky empty reply over fresh mail
      }
      if (text === 'task three') {
        // A fourth ask lands mid-step; the reply for THIS view would be
        // stale, so the model keeps working — the next view holds the ask.
        bmachine.root.append('user', 'task four', 'user')
        return {
          text: '',
          calls: [
            { id: 'f1', tool: 'sys_ref', args: JSON.stringify({ name: 'probe2', at: 'system/berry' }) },
          ],
        }
      }
      if (text === 'task four') {
        // The refolded view holds the arrival: the model folds it into the
        // running turn's one reply — YOURS TO TAKE, witnessed.
        folded = true
        return { text: 'did three and four', calls: [] }
      }
      if (folded && text.startsWith('[mail]') && text.includes('task four')) {
        // The ratify turn: the model goes silent ONLY because the vector
        // states the choice — without it this witness lands a double answer.
        ratifyVector = text
        return { text: '', calls: [] }
      }
      const asked = text.startsWith('[mail]')
        ? ([...answers.keys()].find((k) => text.includes(k)) ?? '')
        : text
      const reply = answers.get(asked)
      if (!reply) return { text: 'stray reply', calls: [] }
      answers.delete(asked)
      return { text: reply, calls: [] }
    },
  }
  bmachine = new Machine({
    tape: btape,
    model: bmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  bmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  bmachine.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  bmachine.root.append('user', 'task one', 'user')
  await bmachine.wake()
  assert.equal(
    btape.coverageOf('berry'),
    undefined,
    'an empty reply over an unanswered ask defers it — the coverage stays put, silence never buries',
  )
  bmachine.root.append('user', 'task two', 'user')
  await bmachine.wake()
  const count = (t: string) =>
    btape.blocks.filter((b) => b.type === 'assistant' && b.payload === t).length
  assert.equal(count('did the first'), 1, 'the deferred ask earns the drain’s first turn, restated as [mail]')
  assert.equal(count('did the second'), 1, 'the newer ask earns its own turn as the newest mail — never dropped')
  const q3 = btape.blocks.length
  await bmachine.wake()
  assert.equal(btape.blocks.length, q3, 'the drain covered everything — a further wake is a no-op')
  bmachine.root.append('user', 'task three', 'user')
  await bmachine.wake()
  assert.equal(count('did three and four'), 1, 'the mid-turn ask was folded into the running reply')
  const ask4 = btape.blocks.find((b) => b.type === 'user' && b.payload === 'task four')!
  assert.ok(
    btape.indexOf(btape.coverageOf('berry')!)! > btape.indexOf(ask4.hash)!,
    'the ratifying turn advanced the coverage over the folded ask',
  )
  assert.ok(
    ratifyVector.startsWith('[mail]') && ratifyVector.includes('empty reply'),
    'the ratify turn carried the machine’s question at the point of use — the choice is stated, never guessed',
  )
  assert.ok(
    ratifyVector.includes('sys_kill'),
    'the vector names the gesture too — an act a processor that cannot say nothing can still say',
  )
  assert.ok(
    ratifyVector.includes('PAST input'),
    'the covered span wears its age — a replayed "[process ended]" notice can never read as current state',
  )
  assert.equal(
    btape.blocks.filter((b) => b.type === 'assistant' && b.payload === 'stray reply').length,
    0,
    'no turn answered outside its charge — no double answer, no stray reply',
  )
  const q4 = btape.blocks.length
  await bmachine.wake()
  assert.equal(btape.blocks.length, q4, 'silence ratified the standing reply — nothing landed, no double answer')
}

// ── infrastructure dies mid-turn: contained, and the machine OWES the wake ──

// A provider out of retries is weather, not a verdict: the trace lands as
// a block (the tape is the record), the process never dies (a wake is a
// floating promise), and the EYE stays put. And THE DEAD HOUR IS DEAD:
// containment itself arms the line's re-wake, so the unpaid mail
// re-earns its turn once the weather clears — no nudge from outside, no
// human typing "continue" three times at a rate-limited provider (the
// original tape: three asks, three 429 deaths, three pokes; now zero).
{
  const wfile = join(dir, 'weather.jsonl')
  const wt = new Tape(
    new JsonlStore(wfile),
    sha256,
    new FsRegisterStore(wfile + '.regs'),
    new FsBlobStore(wfile + '.blobs'),
  )
  let tries = 0
  const flaky: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      if (++tries <= 2) throw new Error('provider: still failing after 4 tries — 429 rate-limited')
      return { text: 'answered at last', calls: [] }
    },
  }
  const wm = new Machine({
    tape: wt,
    model: flaky,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { rewake: 100 },
  })
  wm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  wm.root.append('user', 'an important question', 'user')
  await wm.wake() // the provider is down: the turn dies CONTAINED — no thrown escape
  assert.ok(
    wt.blocks.some(
      (b) => b.type === 'user' && b.by === 'core' && String(b.payload).includes('429'),
    ),
    'the abort is a block — the trace is the record',
  )
  assert.ok(
    ![...wt.trajectory(wt.heads.get('berry'))].some((b) => b.type === 'assistant'),
    'no answer while the weather lasts',
  )
  assert.equal(wt.coverageOf('berry'), undefined, 'the coverage never covered the question')
  // NOTHING from outside — the armed re-wake retries by itself, dies once
  // more (the backoff doubles), and the third completion answers.
  await until(
    () => [...wt.trajectory(wt.heads.get('berry'))].some((b) => b.type === 'assistant'),
    'the dead hour pays itself',
  )
  assert.equal(tries, 3, 'two deaths, then the answer — the re-wake kept re-earning the turn')
  assert.equal(
    wt.blocks.filter((b) => b.type === 'user' && b.by === 'core' && /429/.test(String(b.payload)))
      .length,
    2,
    'each death leaves its trace — an honest record, never a silent spin',
  )
  const said = [...wt.trajectory(wt.heads.get('berry'))].find((b) => b.type === 'assistant')!
  assert.equal(
    String(said.payload),
    'answered at last',
    'an infrastructure death consumes no turn — the owed wake replays the unseen input',
  )
  assert.ok(wt.coverageOf('berry'), 'the surviving turn commits the coverage — the debt is paid, the backoff stands down')
}

// ── deferred mail still holds a wake: the dead bridge cannot recur ──────────

// One to one from a live tape: one ask, one EMPTY completion — the flaky
// processor's silence deferred the mail, and the act's wake was already
// consumed by the turn it earned; nobody owed the next knock, and the
// bridge ask sat unanswered for thirty-eight minutes until a hand
// knocked. The drain now arms the re-wake as it ends unpaid — the
// machine knocks by itself, and the second completion answers: no hand,
// no second ask.
{
  const dfile = join(dir, 'defer.jsonl')
  const dt = new Tape(
    new JsonlStore(dfile),
    sha256,
    new FsRegisterStore(dfile + '.regs'),
    new FsBlobStore(dfile + '.blobs'),
  )
  let dtries = 0
  const dmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return ++dtries === 1 ? { text: '', calls: [] } : { text: 'the bridge, built', calls: [] }
    },
  }
  const dm = new Machine({
    tape: dt,
    model: dmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { rewake: 100 },
  })
  dm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  dm.root.append('user', 'make the bridge', 'user')
  await dm.wake()
  assert.equal(dt.coverageOf('berry'), undefined, 'the empty reply deferred the ask — silence never buries')
  assert.ok(
    ![...dt.trajectory(dt.heads.get('berry'))].some((b) => b.type === 'assistant'),
    'and nothing landed — the flake left no trace to mistake for an answer',
  )
  // NOTHING from outside — no second ask, no hand on the door.
  await until(
    () =>
      [...dt.trajectory(dt.heads.get('berry'))].some(
        (b) => b.type === 'assistant' && b.payload === 'the bridge, built',
      ),
    'the drain re-armed the wake and the machine knocked by itself',
  )
  assert.equal(dtries, 2, 'one flake, one answer — the re-knock is bounded by the mail, never a spin')
  assert.ok(dt.coverageOf('berry'), 'the answering turn commits the coverage — the debt is paid')
}

// ── one exchange, one delivery: a dead turn's word is never a reply ─────────

// One to one from a live tape. A spawned line narrates mid-work ("reading
// the sources now"), runs a call, and the next completion dies at the
// provider. The narration is NOT the turn's ending — the creator must
// never be told the spawn finished and waits (the phantom-delivery tape:
// the root nudged a working agent, which then re-did the work). The armed
// re-wake retries the exchange; its true ending — here a farewell sealed
// by the bare gesture — delivers ONCE.
{
  const pfile = join(dir, 'phantom.jsonl')
  const pt = new Tape(
    new JsonlStore(pfile),
    sha256,
    new FsRegisterStore(pfile + '.regs'),
    new FsBlobStore(pfile + '.blobs'),
  )
  let helperSteps = 0
  const pmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are the root.')) {
        if (!ctx.messages.some((m) => m.role === 'result'))
          return {
            text: '',
            calls: [call('hs1', 'sys_spawn', { at: 'agent/helper', name: 'helper', args: { topic: 'x' } })],
          }
        return { text: 'noted', calls: [] }
      }
      helperSteps++
      if (helperSteps === 1)
        return {
          text: 'reading the sources now',
          calls: [call('hp1', 'sys_ref', { name: 'probe-h', at: 'system/berry' })],
        }
      if (helperSteps === 2) throw new Error('provider: still failing after 4 tries — 429')
      // The farewell is BY NAME — the bare gesture teaches and lives.
      return { text: 'the real findings', calls: [call('he1', 'sys_kill', { name: 'helper' })] }
    },
  }
  const pm = new Machine({
    tape: pt,
    model: pmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { rewake: 100 },
  })
  pm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  pm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  // The helper's equipment: the span reads the BINDER's own cells.
  pm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'berry')
  pm.root.append('set', { key: 'tools/sys_kill', value: { description: 'end' } }, 'berry')
  const hprompt = pm.root.append('assistant', 'You are a helper. Research the topic.', 'berry')
  pm.root.append('ref', { name: 'agent/helper', at: hprompt.hash }, 'berry')
  pm.root.append('user', 'go', 'user')
  await pm.wake()
  await pm.settled()
  const helperLine = () => [...pt.trajectory(pt.heads.get('helper'))]
  assert.ok(
    helperLine().some((b) => b.type === 'assistant' && b.payload === 'reading the sources now'),
    'the narration lives on the helper line',
  )
  assert.ok(
    helperLine().some((b) => b.type === 'user' && b.by === 'core' && /429/.test(String(b.payload))),
    'the death left its trace on the line',
  )
  assert.ok(
    !pt.blocks.some((b) => b.type === 'user' && b.by === 'helper'),
    "a dead turn delivers NOTHING — mid-work narration is never the line's word",
  )
  await until(
    () => pt.blocks.some((b) => b.type === 'user' && b.by === 'helper'),
    'the retried exchange delivers its true ending',
  )
  await until(() => !pt.heads.has('helper'), 'the farewell gesture closes the line')
  await pm.settled()
  const deliveries = pt.blocks.filter((b) => b.type === 'user' && b.by === 'helper')
  assert.equal(deliveries.length, 1, 'one exchange, one delivery — the retry never doubles it')
  assert.equal(
    String(pt.get(deliveries[0]!.parents[1]!)!.payload),
    'the real findings',
    'what delivers is the ending the loop returned — the gesture-sealed reply included',
  )
  assert.equal(helperSteps, 3, 'no completion follows the farewell')
  assert.equal(
    String(pt.get(pt.names.get('helper')!)!.payload),
    'the real findings',
    'the closing ref binds the name to the ending',
  )
}

// ── a stale reply never lands: freshness at landing, by construction ────────

// The dumb-greeting tape: the user says hi, then asks for real work while
// the greeting step is still in flight. The reply composed for the
// hi-only window must NOT land — the machine discards it, refolds, and
// one fresh reply answers everything standing; the drain then ratifies
// silently. The reader never watches the machine answer yesterday's word.
{
  const gfile = join(dir, 'stale.jsonl')
  const gtape = new Tape(
    new JsonlStore(gfile),
    sha256,
    new FsRegisterStore(gfile + '.regs'),
    new FsBlobStore(gfile + '.blobs'),
  )
  let gmachine: Machine
  let greeted = 0
  const gmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text === 'hi') {
        greeted++
        // Mid-step, the real ask lands — the greeting is stale on arrival.
        gmachine.root.append('user', 'make me a search tool', 'user')
        return { text: 'Hello! How can I help?', calls: [] }
      }
      if (text.startsWith('[mail]')) return { text: '', calls: [] } // silence ratifies
      return { text: 'hi — building the search tool', calls: [] }
    },
  }
  gmachine = new Machine({
    tape: gtape,
    model: gmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  gmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  gmachine.root.append('user', 'hi', 'user')
  await gmachine.wake()
  assert.equal(greeted, 1, 'the greeting step ran once — the rerun saw the fresh window')
  const said = gtape.blocks.filter((b) => b.type === 'assistant')
  assert.ok(
    !said.some((b) => String(b.payload).includes('Hello!')),
    'the stale greeting never lands — a turn-ending reply answers the newest word',
  )
  assert.equal(said.length, 1, 'one fresh reply answers everything standing')
  const ask = gtape.blocks.find((b) => b.type === 'user' && b.payload === 'make me a search tool')!
  assert.ok(
    gtape.indexOf(said[0]!.hash)! > gtape.indexOf(ask.hash)!,
    'the reply lands above the ask — the reader never sees an answer to an older window',
  )
  const gq = gtape.blocks.length
  await gmachine.wake()
  assert.equal(gtape.blocks.length, gq, 'the drain ratified silently — a further wake is a no-op')
}

// ── the ratification unit is the covered span: one batch, one turn ──────────

// The eight-kill tape: a long working turn overtakes a backlog of
// process deliveries — its fresh ending stands over all of them — and
// the drain then replayed them ONE EXCHANGE PER TURN: seven [mail]
// turns, seven bare gestures answering seven replays, and the oldest
// stale "[process done]" notice, replayed alone, read as current state
// and killed the live bridge. The mend: mail the line's own words
// already stand over comes back WHOLE — every covered entry in one
// vector, one judgment, one turn — and the coverage clears the span at once.
{
  const kfile = join(dir, 'ratify-span.jsonl')
  const ktape = new Tape(
    new JsonlStore(kfile),
    sha256,
    new FsRegisterStore(kfile + '.regs'),
    new FsBlobStore(kfile + '.blobs'),
  )
  let kmachine: Machine
  let mailTurns = 0
  let spanVector = ''
  let kstage = 0
  const kmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text.startsWith('[mail]')) {
        // The batched ratify turn: every covered delivery rides ONE vector.
        mailTurns++
        spanVector = text
        return { text: '', calls: [] } // silence ratifies the standing reply
      }
      if (kstage === 0) {
        // A delivery lands mid-step: the step in flight is stale — its
        // narration and call are discarded whole.
        kstage = 1
        kmachine.root.append('user', 'note one', 'proc')
        return {
          text: 'working on it',
          calls: [{ id: 'k1', tool: 'sys_ref', args: JSON.stringify({ name: 'work-k' }) }],
        }
      }
      if (kstage === 1) {
        // Two more land while the ending is composed — stale again, the
        // step reruns, and the FRESH ending stands over all three, SEEN:
        // a covered span is always mail the covering reply's window held.
        kstage = 2
        kmachine.root.append('user', 'note two', 'proc')
        kmachine.root.append('user', 'note three', 'proc')
        return { text: 'all done', calls: [] }
      }
      return { text: 'all done', calls: [] }
    },
  }
  kmachine = new Machine({
    tape: ktape,
    model: kmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  kmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  kmachine.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  kmachine.root.append('user', 'build it', 'user')
  await kmachine.wake()
  assert.equal(mailTurns, 1, 'the covered backlog earns ONE ratify turn — never one replay per entry')
  for (const n of ['note one', 'note two', 'note three'])
    assert.ok(spanVector.includes(n), `the vector quotes the whole span — "${n}" rides it`)
  const kthree = ktape.blocks.find((b) => b.type === 'user' && b.payload === 'note three')!
  assert.ok(
    ktape.indexOf(ktape.coverageOf('berry')!)! > ktape.indexOf(kthree.hash)!,
    'one ratification clears the whole span — the coverage stands past the newest covered entry',
  )
  assert.equal(
    ktape.blocks.filter((b) => b.type === 'assistant' && b.payload === 'all done').length,
    1,
    'one fresh ending answers everything standing — no double answer',
  )
  const kq = ktape.blocks.length
  await kmachine.wake()
  assert.equal(ktape.blocks.length, kq, 'the span is covered — a further wake is a no-op')
}

// ── the operator cancels a step: lawful death, on the record, consumed ──────

// A hung completion is cut by the operator's hand: the in-flight attempt
// aborts, the turn dies as the machine's own refusal — the trace lands as
// a block for every display to see — and the mail is consumed: the
// operator's word answered it, so the next wake earns nothing and the
// line waits for fresh input.
{
  const cfile = join(dir, 'cancel.jsonl')
  const ctape = new Tape(
    new JsonlStore(cfile),
    sha256,
    new FsRegisterStore(cfile + '.regs'),
    new FsBlobStore(cfile + '.blobs'),
  )
  const cmodel: Model = {
    id: 'scripted',
    complete: (_ctx: Context, signal?: AbortSignal) =>
      new Promise<StepOutput>((_, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('the wire dropped')))
      }),
  }
  const cmachine = new Machine({
    tape: ctape,
    model: cmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  cmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  cmachine.root.append('user', 'an endless task', 'user')
  const running = cmachine.wake()
  await new Promise((r) => setTimeout(r, 20))
  cmachine.abort()
  await running
  assert.ok(
    ctape.blocks.some(
      (b) =>
        b.type === 'user' && b.by === 'core' && String(b.payload).includes('cancelled by the operator'),
    ),
    'the cancel is on the record — the trace block names the operator',
  )
  const cq = ctape.blocks.length
  await cmachine.wake()
  assert.equal(
    ctape.blocks.length,
    cq,
    'the cancelled mail is consumed — the operator’s word answered it, no retry',
  )
}

// ── "I am done": the root's bare gesture never ends a turn ──────────────────

// The suicide tape, second edition — and the terminator tapes after it:
// told to ratify with an empty reply, a model reaches for the gesture
// named "end", and the machine once REWARDED the reach ("read as: done —
// this turn ends here"), training a terminator no law has. Now the root's
// bare gesture is a no-op that teaches: with words of this turn's own
// laid, the ack names the reply as what answers; over unanswered mail it
// points back at the ask (done-ness never buries — the silence law in
// gesture form); and in both the turn RUNS ON — a reply without calls is
// the one ending. Death by the root's NAME stays refused — wiring, not
// content; a worker's own gesture still closes it at the turn in ONE
// completion; and ending the dead again acks idempotently, because a
// fault only teaches the retry.
{
  const efile = join(dir, 'root-end.jsonl')
  const et = new Tape(
    new JsonlStore(efile),
    sha256,
    new FsRegisterStore(efile + '.regs'),
    new FsBlobStore(efile + '.blobs'),
  )
  const eScript = script([
    { text: 'wrapping up', calls: [call('re1', 'sys_kill', {}), call('re2', 'sys_kill', { name: 'berry' })] },
    { text: 'all wrapped', calls: [] },
    { text: '', calls: [call('re3', 'sys_kill', {})] },
    { text: 'the answer', calls: [] },
    { text: '', calls: [call('sp8', 'sys_spawn', { at: 'agent/worker', name: 'worker', deliver: 'none' })] },
    { text: 'spawned worker', calls: [] },
    { text: '', calls: [call('re4', 'sys_kill', { name: 'worker' })] },
    { text: 'cleanup done', calls: [] },
  ])
  let wturns = 0
  const emodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are a worker')) {
        wturns++
        // A life ends only by NAME — the worker's own included.
        return { text: 'work done', calls: [call('we1', 'sys_kill', { name: 'worker' })] }
      }
      return eScript()
    },
  }
  const em = new Machine({
    tape: et,
    model: emodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  em.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  // By 'berry': the worker's span reads the binder's own cells.
  em.root.append('set', { key: 'tools/sys_kill', value: { description: 'end a line' } }, 'berry')
  em.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  const wprompt = em.root.append('assistant', 'You are a worker. Do the work.', 'berry')
  em.root.append('ref', { name: 'agent/worker', at: wprompt.hash }, 'berry')
  em.root.append('user', 'wrap it up', 'user')
  await em.turn()
  const re1 = et.blocks.find((b) => b.type === 'result' && b.payload?.id === 're1')!
  assert.notEqual(re1.payload.fault, true, 'the stray gesture is no fault — a fault teaches only the retry')
  assert.match(
    String(re1.payload.output),
    /nothing killed, nothing to ratify.*your own words this turn already stand over the mail.*This call changed nothing/s,
    'the ack teaches: the reply answers, the gesture changed nothing',
  )
  assert.ok(
    [...et.trajectory(et.heads.get('berry'))].some(
      (b) => b.type === 'assistant' && b.payload === 'all wrapped',
    ),
    'the turn ran on past the gesture — no terminator ended it',
  )
  const re2 = et.blocks.find((b) => b.type === 'result' && b.payload?.id === 're2')!
  assert.equal(re2.payload.fault, true, 'death by the root name stays refused — wiring, not content')
  assert.match(String(re2.payload.output), /reset vector/, 'the refusal names the concept')
  assert.ok(et.heads.has('berry'), 'the root keeps its head')
  assert.ok(
    !et.blocks.some((b) => closes(b) === 'berry'),
    'no closing signature — the reset vector never signed a death',
  )
  const wrapAsk = et.blocks.find((b) => b.type === 'user' && b.payload === 'wrap it up')!
  assert.ok(
    et.indexOf(et.coverageOf('berry')!)! >= et.indexOf(wrapAsk.hash)!,
    'the ended turn committed its coverage — the mail was answered',
  )

  // The buried-ask half: the gesture as the FIRST act over a fresh ask.
  em.root.append('user', 'a hard question', 'user')
  await em.wake()
  const re3 = et.blocks.find((b) => b.type === 'result' && b.payload?.id === 're3')!
  assert.notEqual(re3.payload.fault, true, 'no fault — a fault teaches only the retry')
  assert.match(String(re3.payload.output), /still stands unanswered/, 'the ack points back at the ask')
  assert.ok(
    [...et.trajectory(et.heads.get('berry'))].some(
      (b) => b.type === 'assistant' && b.payload === 'the answer',
    ),
    'the turn went on and answered — done-ness never buries an ask',
  )

  // The worker: its own NAMED kill ends turn and life at once — one
  // completion, the reply the closing binding, the second end idempotent.
  em.root.append('user', 'make a worker', 'user')
  await em.wake()
  await em.settled()
  await until(() => !et.heads.has('worker'), 'the worker closes by its own gesture')
  assert.equal(wturns, 1, 'no completion follows the farewell — the gesture ended the turn')
  assert.equal(
    String(et.get(et.names.get('worker')!)!.payload),
    'work done',
    'the closing ref binds the name to the reply',
  )
  assert.ok(et.blocks.some((b) => closes(b) === 'worker'), 'the line signs its own closing')
  assert.ok(
    !et.blocks.some((b) => b.type === 'user' && b.by === 'worker'),
    'deliver "none" stays silent — under the gesture ending too',
  )
  em.root.append('user', 'clean up', 'user')
  await em.wake()
  const re4 = et.blocks.find((b) => b.type === 'result' && b.payload?.id === 're4')!
  assert.notEqual(re4.payload.fault, true, 'ending the already-ended is the intent fulfilled')
  assert.match(String(re4.payload.output), /already end/, 'the ack says so, idempotently')
  assert.ok(
    [...et.trajectory(et.heads.get('berry'))].some(
      (b) => b.type === 'assistant' && b.payload === 'cleanup done',
    ),
    'the root steps on — alive after every attempt on its life',
  )
  assert.equal(
    et.blocks.filter((b) => b.type === 'result' && b.payload?.fault === true).length,
    1,
    "one refusal on the whole tape — the machine's own death; every other gesture succeeded",
  )
}

// ── the mute processor's silence: the bare gesture IS the ratification ──────

// The mute-ratify tape: a drain turn's mail already covered by a standing
// reply asks for silence — and a processor that cannot emit an empty
// completion answered with four no-op bash calls and a delivered monologue
// about "answering with silence", for want of a sayable act. The vector
// names the gesture; the gesture, over covered mail, ratifies: nothing
// lands, the coverage advances, the standing reply stays the one answer.
{
  const gfile = join(dir, 'gesture-ratify.jsonl')
  const gt = new Tape(
    new JsonlStore(gfile),
    sha256,
    new FsRegisterStore(gfile + '.regs'),
    new FsBlobStore(gfile + '.blobs'),
  )
  let gm: Machine
  let vec = ''
  let ginjected = false
  const gmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text.startsWith('[mail]')) {
        // The drain turn for the covered ask: a mute model reaches for
        // the act the vector names — it cannot say nothing.
        vec = text
        return { text: '', calls: [call('gr1', 'sys_kill', {})] }
      }
      if (!ginjected) {
        // Lands mid-step: the step in flight is stale and wholly
        // discarded — the fresh reply below covers BOTH asks, seen.
        ginjected = true
        gm.root.append('user', 'second task', 'user')
        return {
          text: '',
          calls: [call('gp1', 'sys_ref', { name: 'gprobe', at: 'system/berry' })],
        }
      }
      return { text: 'did both tasks', calls: [] }
    },
  }
  gm = new Machine({
    tape: gt,
    model: gmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  gm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  gm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  gm.root.append('set', { key: 'tools/sys_kill', value: { description: 'end' } }, 'core')
  gm.root.append('user', 'first task', 'user')
  await gm.wake()
  assert.ok(
    vec.startsWith('[mail]') && vec.includes('sys_kill'),
    'the vector names an act every processor can express — not only the absence of one',
  )
  const gr1 = gt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'gr1')!
  assert.notEqual(gr1.payload.fault, true, 'the gesture over covered mail is no fault')
  assert.match(String(gr1.payload.output), /RATIFIED/, 'the ack states the ratification')
  const ask2 = gt.blocks.find((b) => b.type === 'user' && b.payload === 'second task')!
  assert.ok(
    gt.indexOf(gt.coverageOf('berry')!)! > gt.indexOf(ask2.hash)!,
    'the gesture ratified — the coverage passed the covered ask',
  )
  assert.equal(
    gt.blocks.filter((b) => b.type === 'assistant' && b.by === 'berry').length,
    1,
    'one reply stands — the ratifying turn landed no words, no monologue about silence',
  )
  const gq = gt.blocks.length
  await gm.wake()
  assert.equal(gt.blocks.length, gq, 'ratified by gesture — a further wake is a no-op')
}

// ── a settlement is mail, never urgency: no wait is cut by a corpse ─────────

// The probe-avalanche tape: every sleep-probe's sync wait was cut by the
// exit notice of the PREVIOUS probe, the cut detached the probe into a
// line whose own exit cut the next wait — 25 detached bash lines in one
// session, a file edit detached mid-write, and a model twice diagnosing
// its own machine as "noisy weather". The urgency reader now splits the
// concept: a settlement ([process X done]) earns its turn like any mail,
// but cuts no running wait and stales no composed reply; only a WORD cuts.
{
  const cfile = join(dir, 'no-cut.jsonl')
  const ct = new Tape(
    new JsonlStore(cfile),
    sha256,
    new FsRegisterStore(cfile + '.regs'),
    new FsBlobStore(cfile + '.blobs'),
  )
  const cmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const results = (id: string) => ctx.messages.some((m) => m.role === 'result' && m.id === id)
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? String(newest.text) : ''
      if (text === 'probe one' && !results('cw1')) return { text: '', calls: [call('cw1', 'slow', {})] }
      if (text === 'probe two' && !results('cw2')) return { text: '', calls: [call('cw2', 'slow', {})] }
      if (text === 'probe three' && !results('cw3')) return { text: '', calls: [call('cw3', 'slow', {})] }
      return { text: 'ok', calls: [] }
    },
  }
  const cm = new Machine({
    tape: ct,
    model: cmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  cm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  const cslow = cm.root.append('assistant', '#!/bin/sh\nsleep 1.2\necho slow-ok', 'berry')
  cm.root.append('ref', { name: 'text/slow', at: cslow.hash }, 'berry')
  cm.root.append('set', { key: 'tools/slow', value: { description: 'slow probe' }, at: 'text/slow' }, 'berry')

  cm.root.append('user', 'probe one', 'user')
  const ct1 = cm.turn()
  await until(() => ct.blocks.some((b) => b.type === 'call' && (b.payload as any)?.id === 'cw1'), 'the first probe is in flight')
  await new Promise((r) => setTimeout(r, 300))
  new Line(ct, ct.heads.get('berry'), 'berry').append('user', { head: '[process ghost done]' }, 'ghost')
  void cm.wake('berry')
  await ct1
  const cr1 = ct.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'cw1')!
  assert.ok(
    !String((cr1.payload as any).output ?? '').includes('lives on as'),
    'a settlement landing mid-wait cuts nothing — the call settles inline',
  )
  assert.match(
    answered(ct, cr1 as { payload: any; parents: string[] }),
    /slow-ok/,
    'and the probe answer arrives in this very turn',
  )
  await cm.settled()

  cm.root.append('user', 'probe two', 'user')
  const ct2 = cm.turn()
  await until(() => ct.blocks.some((b) => b.type === 'call' && (b.payload as any)?.id === 'cw2'), 'the second probe is in flight')
  await new Promise((r) => setTimeout(r, 300))
  new Line(ct, ct.heads.get('berry'), 'berry').append('user', 'what is happening???', 'user')
  void cm.wake('berry')
  await ct2
  await cm.settled()
  const cr2 = ct.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'cw2')!
  assert.match(
    String((cr2.payload as any).output ?? ''),
    /new input landed on your line/,
    'a WORD still cuts at once — the urgency channel narrowed, never closed',
  )

  // The tg-bridge tape's own shape: a ROUTED envelope — a daemon's
  // announcement {head:"[name]"}, landing within the announce grace —
  // cut the spawner's very next probe, so every spawn-then-check
  // detached deterministically. The machine never interrupts itself:
  // a routed delivery is mail, never urgency.
  cm.root.append('user', 'probe three', 'user')
  const ct3 = cm.turn()
  await until(() => ct.blocks.some((b) => b.type === 'call' && (b.payload as any)?.id === 'cw3'), 'the third probe is in flight')
  await new Promise((r) => setTimeout(r, 300))
  new Line(ct, ct.heads.get('berry'), 'berry').append('user', { head: '[daemon]' }, 'daemon')
  void cm.wake('berry')
  await ct3
  await cm.settled()
  const cr3 = ct.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'cw3')!
  assert.ok(
    !String((cr3.payload as any).output ?? '').includes('lives on as'),
    'a routed envelope landing mid-wait cuts nothing — the announcement is mail, never urgency',
  )
  assert.match(
    answered(ct, cr3 as { payload: any; parents: string[] }),
    /slow-ok/,
    'and the probe answer arrives in this very turn',
  )
}

// ── a settlement is a report: silence consumes it, the gesture consumes it ──

// The waiting-tax tape (tg-bridge): seven "waiting, no words" replies in one
// session, each bought only because a finished-work notice demanded a
// spoken answer — silence would defer it and the drain would re-serve
// finished work forever. A settlement asks nothing: an empty reply
// consumes it, the bare gesture consumes it with an honest ack, and a
// REAL ask standing beside one keeps the whole span open — silence
// still never buries a question.
{
  const wfile = join(dir, 'settle-consume.jsonl')
  const wt = new Tape(
    new JsonlStore(wfile),
    sha256,
    new FsRegisterStore(wfile + '.regs'),
    new FsBlobStore(wfile + '.blobs'),
  )
  let askSeen = 0
  const wmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? String(newest.text) : ''
      if (text.includes('[process w1 done]')) return { text: '', calls: [] } // silence over a report
      if (text.includes('[process w2 done]'))
        return { text: '', calls: [call('wg1', 'sys_kill', {})] } // the gesture over a report
      if (text.includes('real question')) {
        askSeen++
        if (askSeen === 1) return { text: '', calls: [] } // flaky silence over a REAL ask
        return { text: 'the real answer', calls: [] }
      }
      return { text: 'stray', calls: [] }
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
  wm.root.append('set', { key: 'tools/sys_kill', value: { description: 'kill' } }, 'core')

  // 1. Silence consumes a settlement: the coverage advances, nothing lands,
  //    and a further wake is a no-op — no deferral loop over a report.
  const w1 = new Line(wt, wt.heads.get('berry'), 'berry').append(
    'user',
    { head: '[process w1 done]' },
    'w1',
  )
  await wm.wake('berry')
  assert.ok(
    wt.indexOf(wt.coverageOf('berry')!)! >= wt.indexOf(w1.hash)!,
    'the empty reply consumed the settlement — a report asks nothing',
  )
  const q1 = wt.blocks.length
  await wm.wake('berry')
  assert.equal(wt.blocks.length, q1, 'no re-serve of finished work — the drain is done')

  // 2. The bare gesture consumes it the same way, with an honest ack —
  //    a processor that cannot say an empty completion has a sayable act.
  const w2 = new Line(wt, wt.heads.get('berry'), 'berry').append(
    'user',
    { head: '[process w2 done]' },
    'w2',
  )
  await wm.wake('berry')
  const wg1 = wt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'wg1')!
  assert.match(
    String((wg1.payload as any).output),
    /consumed — the process reports below needed no answer/,
    'the gesture acks the consumption honestly — never "RATIFIED" over a reply that does not exist',
  )
  assert.ok(
    wt.indexOf(wt.coverageOf('berry')!)! >= wt.indexOf(w2.hash)!,
    'the gesture consumed the settlement',
  )
  assert.ok(
    !wt.blocks.some((b) => b.type === 'assistant' && b.payload === 'stray'),
    'no words were forced over a report — the waiting-tax is dead',
  )

  // 3. A REAL ask beside a settlement keeps the span OPEN: flaky silence
  //    defers it — never buries — and the drain's replay earns the answer.
  new Line(wt, wt.heads.get('berry'), 'berry').append('user', { head: '[process w3 done]' }, 'w3')
  const ask = new Line(wt, wt.heads.get('berry'), 'berry').append('user', 'real question', 'user')
  await wm.wake('berry')
  assert.ok(
    (wt.indexOf(wt.coverageOf('berry')!) ?? -1) < wt.indexOf(ask.hash)!,
    'silence over a span holding a real ask defers — a question is never consumed unread',
  )
  await wm.wake('berry')
  assert.equal(
    wt.blocks.filter((b) => b.type === 'assistant' && b.payload === 'the real answer').length,
    1,
    'the replay earns the answer once — deferral held, the ask survived the settlement beside it',
  )
}

// ── the budget is a gauge on the dashboard, not a hidden wall ───────────────

// The budget-fault tapes: eight runs killed mid-work at step 24 with no
// warning — enforcement without visibility is a trap. The last quarter
// of a turn's steps counts down at the view's tail; the model wraps up
// or spawns instead of dying blind. Past the wall the fault still lands:
// the meter is a gauge, never a new ceiling.
{
  const mfile = join(dir, 'meter.jsonl')
  const mt = new Tape(
    new JsonlStore(mfile),
    sha256,
    new FsRegisterStore(mfile + '.regs'),
    new FsBlobStore(mfile + '.blobs'),
  )
  const notes: (string | undefined)[] = []
  const mmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const last = ctx.messages[ctx.messages.length - 1]
      notes.push(last && 'text' in last && last.text.startsWith('[budget]') ? last.text : undefined)
      return {
        text: '',
        calls: [call(`mt${notes.length}`, 'sys_ref', { name: `m${notes.length}`, at: 'system/berry' })],
      }
    },
  }
  const mm = new Machine({
    tape: mt,
    model: mmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { turnSteps: 3 },
  })
  mm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  mm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  mm.root.append('user', 'work until the wall', 'user')
  await mm.wake()
  assert.equal(notes[0], undefined, 'the meter stays silent while the road is long')
  assert.match(String(notes[1]), /^\[budget\] 2 of 3 steps remain/, 'the countdown starts in the last quarter')
  assert.match(String(notes[2]), /^\[budget\] 1 of 3 steps remain/, 'and counts down to the wall')
  assert.match(
    String(notes[1]),
    /a next turn is earned by input, never promised/,
    'the meter states the WAITS truth — parking on a promised continuation is never offered',
  )
  const wall = mt.blocks.find(
    (b) => b.type === 'user' && b.by === 'core' && /step budget exceeded/.test(String(b.payload)),
  )
  assert.ok(wall, 'past the wall the fault still lands — a gauge, not a new ceiling')
  assert.match(
    String(wall!.payload),
    /a fresh turn comes only when input lands on it/,
    'the wall fault promises no continuation nobody owes',
  )
}


rmSync(dir, { recursive: true, force: true })
