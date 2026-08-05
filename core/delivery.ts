import type { Hash } from './block.ts'
import type { Budgets } from './budgets.ts'
import type { Defer } from './ports.ts'
import { deliverAt } from './spawn.ts'
import { Branch, type Tape } from './tape.ts'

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

/**
 * The re-wake backoff law: start at the base, double while the weather
 * lasts, cap at 16× — ONE law for a line's re-wakes and the owed
 * re-lands alike (two inline copies once stood, one tuning away from a
 * machine that retries its mail and its deliveries on different clocks).
 * It lives with the delivery organ; the machine's re-wake reads it here.
 */
export const backoff = (prior: number | undefined, base: number): number =>
  Math.min(prior ? prior * 2 : base, base * 16)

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
  /**
   * The delivery is ON the tape: the sender's exit debt, if any, is
   * paid. The run register clears HERE, never at the close — a store
   * that refused the quote left the debt standing, and a crash in that
   * window must find the register for resume() to pay (the close once
   * dropped it unconditionally while land() swallowed the refusal into
   * RAM: a lost delivery with no debt).
   */
  landed(by: string): void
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
    // Routing is the spawn's OWN word, read by THE deliver reader
    // (deliverAt) — the same one bornTo re-arms the stream by.
    const d = deliverAt(tape, site)
    if (d === 'none') return null
    if (d && d !== 'here') return tape.heads.has(d) && !this.d.closing(d) ? d : this.d.root
    const by = tape.get(site)?.by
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
    this.d.landed(by)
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
    const delay = backoff(this.relanding?.delay, this.d.budgets.rewake)
    const cancel = this.d.defer(delay, () => {
      this.relanding = { delay }
      for (const x of this.undelivered.splice(0)) this.land(x.target, x.payload, x.by, x.from)
      if (!this.undelivered.length) this.relanding = undefined
    })
    this.relanding = { cancel, delay }
  }
}
