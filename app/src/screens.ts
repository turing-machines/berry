import type { Block } from './machine'

/**
 * Screens: every line of the tape has one — §7 of the concept made literal,
 * a screen being a projection of the tape. The main line is berry's own
 * screen; every prompt-bodied call forks a line, and that line shows as a
 * screen of its own. The transcript is a screen's default projection; a
 * surface its owner draws (a screen* ref) takes the front. All of it is
 * derived from parents[] — the client composes projections, the kernel
 * knows nothing.
 */

export type Screen = {
  /** The call-site block hash — stable identity of the line. */
  id: string
  /** The owner whose line this is: the screen's title. */
  tool: string
  /** The screen this line was spawned from; 'main' is berry's line. */
  parent: string
  /** True once the line merged back into its caller. */
  done: boolean
}

/** The naming convention for surfaces: "screen" and everything under it. */
export const isSurfaceName = (name: unknown): boolean =>
  String(name ?? '').startsWith('screen')

export type Screens = {
  all: Map<string, Screen>
  /** Screen id (or 'main') → the blocks on that line, in tape order. */
  rows: Map<string, Block[]>
}

/**
 * Assign every block to its line by walking first parents. The one seam is
 * the branch seed: the kernel forks a callee at the call site and seeds it
 * with an args block — a 'user'-typed block whose author is not the outside
 * user and whose first parent is a 'call' block. Everything else inherits
 * the line of its first parent; a result block whose call spawned a line
 * completes its screen.
 */
export function screensOf(blocks: Block[]): Screens {
  const all = new Map<string, Screen>()
  const rows = new Map<string, Block[]>([['main', []]])
  const home = new Map<string, string>() // block hash → screen id
  const byHash = new Map<string, Block>()
  const spawned = new Map<string, string>() // call payload.id → screen id

  const put = (id: string, b: Block) => {
    if (!rows.has(id)) rows.set(id, [])
    rows.get(id)!.push(b)
    home.set(b.hash, id)
  }

  for (const b of blocks) {
    byHash.set(b.hash, b)
    const p = b.parents[0]
    const site = p ? byHash.get(p) : undefined

    if (b.type === 'user' && b.by !== 'user' && site?.type === 'call') {
      const scr: Screen = {
        id: site.hash,
        tool: String(site.payload?.name ?? b.by),
        parent: home.get(site.hash) ?? 'main',
        done: false,
      }
      all.set(scr.id, scr)
      if (site.payload?.id != null) spawned.set(String(site.payload.id), scr.id)
      put(scr.id, b)
      continue
    }

    let where = p ? home.get(p) : 'main'
    if (where === undefined) {
      // The replayed tail was clipped mid-line: group strays by author so
      // they land on a screen instead of littering berry's own. 'boot' is
      // the owner name of tapes from before the agent was named berry.
      const owner = b.by === 'user' || b.by === 'berry' || b.by === 'boot' || b.by === 'kernel'
      where = owner ? 'main' : `lost:${b.by}`
      if (!owner && !all.has(where))
        all.set(where, { id: where, tool: b.by, parent: 'main', done: false })
    }
    put(where, b)

    if (b.type === 'result') {
      const scr = spawned.get(String(b.payload?.id))
      if (scr) all.get(scr)!.done = true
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
