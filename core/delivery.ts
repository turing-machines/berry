import type { Hash } from './block.ts'
import type { Defer } from './ports.ts'
import { Branch, type Tape } from './tape.ts'
import { tryParse, type Budgets } from './view.ts'

/**
 * Where a reply lands — routing and the owed re-land. This module hides
 * ONE decision: how a delivery finds a line that can EARN A TURN (the
 * spawn's own deliver word, read from its site at every delivery; a dead
 * or closing target falls back to the root — never a lost reply, never a
 * quote buried in a grave) and what happens when the store refuses the
 * quote (the routing is owed: one timer re-lands every refused delivery,
 * the route re-read, backing off while the weather lasts). Invariant:
 * the reply itself always lives on its own line — a crash during store
 * weather loses the routing alone, never content, and never a silent
 * drop while the machine lives.
 */

export type DeliveryDeps = {
  tape: Tape
  /** The reset vector's name — the fallback every dead route takes. */
  root: string
  budgets: Budgets
  defer: Defer
  /** A closing line is dead as a route — its act refused every further turn. */
  closing(name: string): boolean
  /** A route must be able to earn a turn — only a stepped spawner routes. */
  stepped(name: string): boolean
  /** Wake the receiving line — the delivery landed at the act. */
  wake(name: string): void
}

export class Delivery {
  private readonly d: DeliveryDeps
  /**
   * Deliveries the store refused: the reply already lives on its line,
   * but its ROUTING exists nowhere else — process RAM, and the one
   * stated limit of containment.
   */
  private readonly undelivered: Array<{
    target: string
    payload: unknown
    by: string
    from: Hash
  }> = []
  private relanding?: { cancel?: () => void; delay: number }

  constructor(d: DeliveryDeps) {
    this.d = d
  }

  /**
   * Where a spawned line's replies land, read from its site at every
   * delivery: "none" is silence; "here" the line that spawned it, said
   * out loud (the stream opt-in reads the same word); a named line,
   * while it lives; omitted, the line that spawned it. A dead target
   * falls back to the root.
   */
  route(site: Hash): string | null {
    const { tape } = this.d
    const call = tape.get(site)
    // Routing is the spawn's OWN word (at, name, deliver) and only a
    // sys_spawn site carries it: a degraded call's site holds the TOOL's
    // args, where a parameter named "deliver" is the tool's business and
    // must never hijack the delivery — the same shape test resume()
    // derives by.
    const p = call?.payload as { name?: unknown; args?: unknown } | undefined
    const a =
      p?.name === 'sys_spawn'
        ? (tryParse(String(p.args ?? '')) as Record<string, unknown> | string | null)
        : null
    const d = a && typeof a === 'object' && !Array.isArray(a) ? a.deliver : undefined
    if (d === 'none') return null
    if (typeof d === 'string' && d && d !== 'here')
      return tape.heads.has(d) && !this.d.closing(d) ? d : this.d.root
    const by = call?.by
    return by && !this.d.closing(by) && this.d.stepped(by) ? by : this.d.root
  }

  /** Land a delivery at the act: merge onto the target line, wake it. */
  land(target: string | null, payload: unknown, by: string, from: Hash): void {
    if (target === null) return
    const { tape } = this.d
    const line = tape.heads.has(target) && !this.d.closing(target) ? target : this.d.root
    try {
      new Branch(tape, tape.heads.get(line), line).merge('user', payload, by, from)
    } catch {
      // The store refused the QUOTE — the reply itself is already on its
      // line. The routing is owed: re-land once the weather turns.
      this.undelivered.push({ target, payload, by, from })
      this.reland()
      return
    }
    this.d.wake(line)
  }

  /**
   * Arm the owed re-land: one timer drains every refused delivery, each
   * re-entering land() whole — the route re-read, the fallback re-taken.
   * Doubling while the store's weather lasts, capped like the re-wakes;
   * a clean drain resets the backoff.
   */
  private reland(): void {
    if (this.relanding?.cancel) return
    const delay = Math.min(
      this.relanding ? this.relanding.delay * 2 : this.d.budgets.rewake,
      this.d.budgets.rewake * 16,
    )
    const cancel = this.d.defer(delay, () => {
      this.relanding = { delay }
      for (const x of this.undelivered.splice(0)) this.land(x.target, x.payload, x.by, x.from)
      if (!this.undelivered.length) this.relanding = undefined
    })
    this.relanding = { cancel, delay }
  }
}
