import { closes } from '../../core/image.ts'

import type { Block } from './tape'

/**
 * Screens: every line of the tape has one — §7 of the concept made literal,
 * a screen being a projection of the tape. The main line is berry's own
 * screen; every prompt-bodied call forks a line, and that line shows as a
 * screen of its own. The feed is a screen's default projection; a
 * surface its owner draws (a screen* ref) takes the front. All of it is
 * derived from parents[] — the client composes projections, the core
 * knows nothing.
 */

export type Screen = {
  /** The call-site block hash — stable identity of the line. */
  id: string
  /** The owner whose line this is: the screen's title. */
  tool: string
  /** The durable name the line was born under (the birth ref) — a spawned run, a call line. */
  name?: string
  /** The screen this line was spawned from; 'berry' is the root agent's line. */
  parent: string
  /** True once the line ENDED: merged back into its caller (a synchronous
   * callee), or closed by re-binding its own name (a named run — the core's
   * closing signature, closes()). A spawn's ack never ends anything. */
  done: boolean
}

/** The naming convention for surfaces: "screen" and everything under it. */
export const isSurfaceName = (name: unknown): boolean =>
  String(name ?? '').startsWith('screen')

export type Screens = {
  all: Map<string, Screen>
  /** Screen id (or 'berry') → the blocks on that line, in tape order. */
  rows: Map<string, Block[]>
}

/**
 * Assign every block to its line by walking first parents. The one seam is
 * the callee seed: the core forks a callee line at the call site and seeds it
 * with an args block — a 'user'-typed block whose author is not the outside
 * user and whose first parent is a 'call' block. Everything else inherits
 * the line of its first parent.
 *
 * A screen ENDS the way its line ends, both signals structural:
 * - a merged result whose second parent sits on the line (the synchronous
 *   return — §6's merge);
 * - the closing signature — a ref re-binding the line's own name, authored
 *   by that name (closes(), the core's one liveness reader). The line's
 *   name arrives by its birth ref: a ref binding a call-site block.
 * Never by payload id: a spawn's result is the ACK — the run is still
 * working when it lands.
 */
export function screensOf(blocks: Block[]): Screens {
  const all = new Map<string, Screen>()
  const rows = new Map<string, Block[]>([['berry', []]])
  const home = new Map<string, string>() // block hash → screen id
  const byHash = new Map<string, Block>()
  const nameOf = new Map<string, string>() // call-site hash → the line's durable name (its birth ref)
  const named = new Map<string, string>() // durable name → screen id

  const put = (id: string, b: Block) => {
    if (!rows.has(id)) rows.set(id, [])
    rows.get(id)!.push(b)
    home.set(b.hash, id)
  }

  for (const b of blocks) {
    byHash.set(b.hash, b)
    const p = b.parents[0]
    const site = p ? byHash.get(p) : undefined

    // A line's first block continues a call block. THREE birth shapes: a
    // 'user' seed (a callee's args), or — once the site wears its birth
    // ref — ANY block of the born line: an agent's 'set' equipment, and a
    // process's own first chunk (a spawn with no args lands no "{}" seed,
    // so the line opens with its own words — the duplicated-bridge tape:
    // tg_bridge chunks fell into berry's feed beside the envelopes
    // quoting them, one content twice on one screen). The birth ref is
    // the structural seam — it lands before any block of the born line
    // (launch: ref, then open; an agent: ref, then equipment) — and it
    // still tells a spawned line's 'set' from a sys_set act laying a
    // cell over its own call block. The projection follows the tape's
    // signature, never its own heuristic.
    //
    // MAIL IS NEVER A BIRTH: a caller's head stands ON its call block for
    // the whole synchronous run, so words landing on the caller in that
    // window — a routed envelope (the delivery merge), another line's
    // sys_out, the outside user typing mid-call, a core fault — continue
    // the CALLER's line while continuing a call block. Authorship is the
    // signature that tells them from a birth: every opening is laid by
    // the call's own author (the caller seeds args, equips, re-lays at
    // resume), so a 'user' block from any OTHER author is mail into the
    // line whose tip the call is — the migrated-feed tape: one envelope
    // read as a bash call's seed, and the root line's whole tail (the
    // user's own words included) rendered inside that dead call's screen.
    const mail = b.type === 'user' && b.by !== site?.by
    let where: string | undefined
    if (site?.type === 'call' && !mail && (b.type === 'user' || nameOf.has(site.hash))) {
      if (!all.has(site.hash)) {
        const scr: Screen = {
          id: site.hash,
          tool: String(site.payload?.name ?? b.by),
          parent: home.get(site.hash) ?? 'berry',
          done: false,
        }
        // The birth ref may precede the seed (spawn refs, then steps): the
        // name waits in nameOf either way.
        const nm = nameOf.get(scr.id)
        if (nm !== undefined) {
          scr.name = nm
          named.set(nm, scr.id)
        }
        all.set(scr.id, scr)
      }
      where = site.hash
    } else {
      where = p ? home.get(p) : 'berry'
      if (where === undefined) {
        // The replayed tail was clipped mid-line: group strays by author so
        // they land on a screen instead of littering berry's own.
        const owner = b.by === 'user' || b.by === 'berry' || b.by === 'core' || b.by === 'port'
        where = owner ? 'berry' : `lost:${b.by}`
        if (!owner && !all.has(where))
          all.set(where, { id: where, tool: b.by, parent: 'berry', done: false })
      }
    }
    put(where, b)

    if (b.type === 'ref') {
      const closed = closes(b)
      if (closed !== undefined) {
        // The closing signature ends the named line.
        const scr = named.get(closed)
        if (scr) all.get(scr)!.done = true
      } else if (byHash.get(String(b.payload?.at))?.type === 'call') {
        // A ref binding a call site is a line's birth certificate.
        const at = String(b.payload.at)
        if (!nameOf.has(at)) {
          const nm = String(b.payload?.name ?? '')
          nameOf.set(at, nm)
          const scr = all.get(at)
          if (scr && scr.name === undefined) {
            scr.name = nm
            named.set(nm, scr.id)
          }
        }
      }
    }

    // The synchronous return: a merge whose second parent sits on a line
    // ends that line's screen.
    if (b.type === 'result' && b.parents[1]) {
      const scr = all.get(home.get(b.parents[1]) ?? '')
      if (scr) scr.done = true
    }
  }

  return { all, rows }
}

/**
 * A run of consecutive data blocks by one author is one tile container;
 * only its first block renders, the rest fold in.
 */
export function dataRun(rows: Block[], index: number): Block[] | undefined {
  const b = rows[index]
  if (b?.type !== 'data') return undefined
  const prev = rows[index - 1]
  if (prev?.type === 'data' && prev.by === b.by) return undefined
  const run: Block[] = []
  for (let k = index; k < rows.length && rows[k]!.type === 'data' && rows[k]!.by === b.by; k++)
    run.push(rows[k]!)
  return run
}
