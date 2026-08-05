/**
 * The display's line law: a line's blocks show on ITS screen — the birth
 * ref is the seam the projection follows.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/display.ts`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'


const dir = mkdtempSync(join(tmpdir(), 'berry-display-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

// ── the display's line law: a line's blocks show on ITS screen ──────────────

// The duplicated-bridge tape: a process spawned with NO args lands no
// "{}" seed, so its line opens with its own first chunk — a birth shape
// the display's seam did not know. The chunks fell into berry's feed
// beside the envelopes quoting them: one content, twice on one screen.
// The structural signature was already parsed and then ignored — the
// birth ref lands before any block of the born line, so a named site's
// continuation IS the line, whatever the block's type.
{
  // A computed specifier keeps the expo app out of tsc's graph; the
  // witness still runs the real projection.
  const mod = './../app/src/screens.ts'
  const { screensOf } = await import(mod)
  const blk = (hash: string, type: string, by: string, parents: string[], payload: unknown) =>
    ({ hash, type, by, parents, payload }) as any
  const feed = [
    blk('c1', 'call', 'berry', [], {
      id: 'x',
      name: 'sys_spawn',
      args: '{"at":"tg/bridge","name":"tg_bridge","deliver":"here"}',
    }),
    blk('r1', 'ref', 'berry', ['c1'], { name: 'tg_bridge', at: 'c1' }),
    blk('a1', 'result', 'berry', ['r1'], { id: 'x', name: 'sys_spawn', output: 'spawned "tg_bridge"' }),
    blk('ch1', 'assistant', 'tg_bridge', ['c1'], '[tg] hello'),
    blk('env', 'user', 'tg_bridge', ['a1', 'ch1'], { head: '[tg_bridge]' }),
    blk('ch2', 'assistant', 'tg_bridge', ['ch1'], '[tg] again'),
    blk('cl', 'ref', 'tg_bridge', ['ch2'], { name: 'tg_bridge', at: 'ch2' }),
  ]
  const scr = screensOf(feed)
  assert.deepEqual(
    (scr.rows.get('c1') ?? []).map((b: any) => b.hash),
    ['ch1', 'ch2', 'cl'],
    "a seedless process's chunks live on ITS screen — the birth ref is the seam",
  )
  assert.deepEqual(
    (scr.rows.get('berry') ?? []).map((b: any) => b.hash),
    ['c1', 'r1', 'a1', 'env'],
    'the caller keeps the site, the birth ref, the ack, and the quoting envelope — content once per screen',
  )
  assert.equal(scr.all.get('c1')?.name, 'tg_bridge', 'the screen wears the durable name')
  assert.equal(scr.all.get('c1')?.done, true, 'the closing signature still ends the screen')
}


// The migrated-feed tape: a caller's head stands ON its call block for the
// whole synchronous run, and a routed envelope landed in that window — the
// delivery merge's first parent was the bash CALL block. The seam read the
// envelope as the callee's seed, and the root line's entire tail — the
// merged result, every later turn, the user's own next message — rendered
// inside the dead bash call's screen: "my request showed up in another
// trajectory". Mail is never a birth: the opening is laid by the call's
// own author; foreign authorship continues the first parent's line.
{
  const mod = './../app/src/screens.ts'
  const { screensOf } = await import(mod)
  const blk = (hash: string, type: string, by: string, parents: string[], payload: unknown) =>
    ({ hash, type, by, parents, payload }) as any
  const feed = [
    blk('sc', 'call', 'berry', [], { id: 's', name: 'sys_spawn', args: '{"name":"tg_bridge"}' }),
    blk('sr', 'ref', 'berry', ['sc'], { name: 'tg_bridge', at: 'sc' }),
    blk('sa', 'result', 'berry', ['sr'], { id: 's', name: 'sys_spawn', output: 'spawned' }),
    blk('c1', 'call', 'berry', ['sa'], { id: 'x', name: 'bash', args: '{"command":"date"}' }),
    blk('sd', 'user', 'berry', ['c1'], '{"command":"date"}'), // the callee's seed — the caller lays it
    blk('ch', 'assistant', 'tg_bridge', ['sc'], '[tg] poll error'),
    blk('env', 'user', 'tg_bridge', ['c1', 'ch'], { head: '[tg_bridge]' }), // mail mid-call: first parent IS the call block
    blk('out', 'assistant', 'bash', ['sd'], 'Wed Aug 5'),
    blk('res', 'result', 'berry', ['env', 'out'], { id: 'x', name: 'bash', output: '' }),
    blk('w1', 'assistant', 'berry', ['res'], 'the bridge is alive'),
    blk('u1', 'user', 'user', ['w1'], 'ok now build the search tool'),
  ]
  const scr = screensOf(feed)
  assert.deepEqual(
    (scr.rows.get('c1') ?? []).map((b: any) => b.hash),
    ['sd', 'out'],
    "the callee's screen holds exactly its seed and its output — never the caller's tail",
  )
  assert.deepEqual(
    (scr.rows.get('berry') ?? []).map((b: any) => b.hash),
    ['sc', 'sr', 'sa', 'c1', 'env', 'res', 'w1', 'u1'],
    "mail landing while the caller waits on a call stays on the CALLER's screen, and the line never migrates",
  )
}

rmSync(dir, { recursive: true, force: true })
