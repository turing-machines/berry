import { chunkHead, exitEnvelope, type Exit } from './aci/protocol.ts'
import { opens } from './aci/readers.ts'
import { quoteText, spoken, stringify } from './aci/window.ts'
import type { Block, Hash } from './block.ts'
import type { Budgets } from './budgets.ts'
import { fault } from './fault.ts'
import { binding, closes, code, imageAt, input, unseen } from './image.ts'
import { SETTLE_MS, type Args, type Defer, type Peripheral, type Pipe, type Redactor } from './ports.ts'
import { bornTo } from './spawn.ts'
import { Line, type Tape } from './tape.ts'

/**
 * The pipe-line: how a CODE text lives. ONE atom — a peripheral process
 * bound to a line: its settled output lands on the line as blocks, unseen
 * input on the line past its coverage is written into its stdin, and its exit
 * is the closing act. A one-shot command and a daemon are the same run —
 * they differ only in when the process exits. This module hides ONE
 * decision — everything between the open and the closing ref: the seed,
 * the chunk landing, the response deliveries, the exit, the leash (the
 * register), and resumption. Invariants: never a lost reply — a crash
 * leaves a debt the next start's resume() pays; a chunk answering stdin
 * delivers (it is the process's turn-reply); the FIRST settled words of a
 * run that keeps running deliver too — the process ANNOUNCES itself, so a
 * daemon's "ready" reaches its spawner without a poll (the poll-watch
 * tapes: twenty-two reads at one silent line) — while later unprompted
 * output lands silently and the exit delivers it: the QUIET DEFAULT a
 * build wants. A spawn that NAMED its delivery target ("here" or a line)
 * STREAMS instead: every settled chunk delivers, one envelope per grace
 * window — a pushing daemon's frames are mail, and a streak of stamped
 * repeats (equal modulo digit runs) thins its wakes to the powers of
 * two, every chunk still landing; a died exit QUOTES the
 * line's last words when it spoke them — a bare "exit code 1" with the
 * traceback one block below is how graves get exhumed three times; the
 * flood budget bounds what one process may land.
 *
 * A synchronous code call is the same run, awaited: the caller holds the
 * exit within the sync budget and the result quotes the line; past the
 * budget the run DETACHES — it is named, leashed, and
 * lives on detached, its exit delivering back to the caller's line. The
 * timeout-kill class dies here: a slow build is detached and watched,
 * never shot.
 */

/** The coalesced-repeat statement — the one spelling both flush sites land. */
const repeated = (n: number): string =>
  `[the previous line repeated ${n} more time${n === 1 ? '' : 's'}]`

/**
 * The stamped-repeat key: the chunk with its digit runs collapsed. A
 * daemon stamps wall-clock time and counters onto one repeating message
 * — the volatile channel is numeric — and exact equality read every
 * stamp as news (the 409-conflict tape: one poison "poll err: HTTP
 * Error 409" every eight seconds for eight minutes, each repeat
 * "distinct" by its timestamp, each frame waking the deliver target,
 * the target's replies waking the spawner — half a session's tape spent
 * restating one fact). The residue must still carry a letter: a
 * pure-number stream is data, never a repeating message. The key thins
 * ATTENTION only — every chunk still LANDS, because a digit-varying
 * repeat is not provably empty: "text='1'" then "text='2'" through a
 * bridge is two user messages, and eating the second would lose mail.
 */
const gist = (s: string): string | undefined => {
  const g = s.replace(/\d+/g, '#')
  return /\p{L}/u.test(g) ? g : undefined
}

/**
 * Repetition earns thinning attention — the frame-delivery twin of the
 * re-wake backoff (delivery.ts: doubling while the weather lasts): a
 * streak of stamped repeats delivers WHOLE for its first eight — a
 * bridge's own template ("[tg] chat=<id> from=<name>: <text>")
 * gist-matches across REAL user messages whenever the texts are
 * numeric, and a short run of look-alike frames is mail, never noise —
 * then at the powers of two, then every 64th: no human produces eight
 * gist-equal frames in a row, every storm does, and a spinning daemon
 * becomes a bounded drizzle while the woken reader's window holds
 * every skipped frame; the record is whole.
 */
const due = (streak: number): boolean =>
  streak < 8 || (streak < 64 ? (streak & (streak - 1)) === 0 : streak % 64 === 0)

export type RunDeps = {
  tape: Tape
  budgets: Budgets
  peripheral: Peripheral
  redact: Redactor
  /** The scheduler behind the sync budget and the announcement's grace. */
  defer: Defer
  /** Where a run's site says its replies land: a living line's name, or null for silence. */
  route(site: Hash): string | null
  /** Land a delivery: merge the envelope onto the target line and wake it. */
  land(target: string | null, payload: unknown, by: string, from: Hash): void
}

/** What a synchronous await comes back with. */
export type SyncExit = {
  out: string
  died: boolean
  reason?: string
  /** Set when the wait ended early: the run detached and lives on under this name. */
  detachedAs?: string
  /** The wait was CUT by fresh input on the caller's line, not by the budget. */
  cut?: boolean
  /** The peripheral's one-line statement of how args were delivered. */
  how?: string
}

type Run = {
  /** The line's name — absent while a sync call stays anonymous. */
  name?: string
  /** What the call named — the display name faults and results carry. */
  given: string
  /** Who authors the line's blocks: the name, or the tool for an anonymous callee. */
  owner: string
  line: Line
  site: Hash
  pipe?: Pipe
  /** Detached: the exit delivers and closes. Awaited: the exit resolves the caller. */
  detached: boolean
  /** The spawn NAMED a delivery target: every settled chunk delivers — a pushing daemon's frames are mail. */
  stream?: boolean
  /** The pending frame delivery's cancel (stream runs): one envelope per grace window, at the newest words. */
  frame?: () => void
  /** The newest undelivered frame — where the pending envelope points. */
  frameAt?: Hash
  /** stdin written since the last settled chunk — the next chunk is a response and delivers. */
  owed: boolean
  /** Chars landed — the flood budget's meter. */
  landed: number
  /** Blocks landed — a clean exit with none delivers plain text, never a quote of the seed. */
  chunks: number
  /** The newest landed chunk's text — an identical repeat coalesces against it. */
  last?: string
  /** Repeats of `last` not landed yet — flushed as one statement at the next distinct chunk or the exit. */
  dups?: number
  /** Consecutive landed chunks equal to their predecessor modulo digit runs — the attention-thinning streak. */
  streak?: number
  /** The pending announcement of the run's FIRST settled words (see open): its cancel. */
  announce?: () => void
  /** The stream so far, for the synchronous result. Straight concatenation. */
  out: string
  /** An end-act reason: the exit is then a lawful ending, never a fault. */
  ended?: string
  /** A flood kill's reason — outranks the exit's own cause. */
  flood?: string
  exited?: { code: number | null; cause?: string }
  finish: (r: { out: string; died: boolean; reason?: string; how?: string }) => void
  done: Promise<{ out: string; died: boolean; reason?: string; how?: string }>
}

export class Runs {
  /** Every process alive in this machine — sync-awaited and detached alike. */
  private readonly live = new Set<Run>()
  private readonly byName = new Map<string, Run>()
  private readonly d: RunDeps

  constructor(d: RunDeps) {
    this.d = d
  }

  /** Names of processes alive in this machine — the operator's guard. */
  get procs(): string[] {
    return [...this.byName.keys()]
  }

  /** True while any detached run still owes its exit — quiescence waits on these. */
  get pending(): boolean {
    return [...this.live].some((r) => r.detached)
  }

  /** Every detached run's exit — quiescence awaits them. */
  all(): Promise<unknown> {
    return Promise.all([...this.live].filter((r) => r.detached).map((r) => r.done))
  }

  /** A live process on this name? The one liveness question the machine asks. */
  alive(name: string): boolean {
    return this.byName.has(name)
  }

  /**
   * A live run's OS identity — what an outside look actually meets: the
   * peripheral materializes the script under the RUN's name, so the pid
   * is the one honest handle for ps/kill -0 priors (the 409 tape: a
   * ps-grep by the source filename read a live daemon as dead).
   */
  info(name: string): { pid?: number } | undefined {
    const run = this.byName.get(name)
    return run ? { pid: run.pipe?.pid } : undefined
  }

  /** Room for one more detached run — checked before any register is touched. */
  admit(): void {
    const detached = [...this.live].filter((r) => r.detached).length
    if (detached >= this.d.budgets.procs)
      fault(`the process table is full (${detached} running) — wait for an exit, sys_kill one, or spawn less at once`)
  }

  /**
   * Launch a detached run: the register is written BEFORE the birth ref —
   * a crash between the two leaves a resumable run whose name the head
   * still resolves; the reverse order would leave a named run no restart
   * ever pays. The line forks at the site; the args seed it once, at birth.
   */
  launch(r: {
    name: string
    given: string
    script: string
    args: Args
    caller: Line
    site: Hash
    by: string
    /** The spawn named its delivery target: stream every settled chunk. */
    stream?: boolean
    /** What the address resolved to — the birth ref's set-time pin (P2), the certificate's answer when the address never resolves on the tape (a peripheral path ingested at the spawn). */
    code?: Hash
  }): { pid?: number; how?: string } {
    const line = new Line(this.d.tape, r.site, r.name)
    this.d.tape.setLeash(r.name, r.site)
    if (r.code) r.caller.merge('ref', { name: r.name, at: r.site }, r.by, r.code)
    else r.caller.append('ref', { name: r.name, at: r.site }, r.by)
    const run = this.open({
      name: r.name,
      given: r.given,
      owner: r.name,
      script: r.script,
      args: r.args,
      line,
      site: r.site,
      by: r.by,
      detached: true,
      stream: r.stream,
    })
    return { pid: run.pipe?.pid, how: run.pipe?.how }
  }

  /**
   * The synchronous code call: the same run, awaited. Within the sync
   * budget the exit resolves the caller and the result quotes the line.
   * Past it the run detaches to a detached one: named, leashed, its exit
   * delivering to the caller's line — a slow process is watched, never
   * shot. And a FRESH WORD on the caller's line ends the wait the same
   * way, at once: the caller's responsiveness is bounded by its input,
   * never by the peripheral (the tg-in tape: a user's "what's
   * happening???" sat unseen behind a stuck call for the full sync
   * budget). The operator's cancel kills the run instead: a cancelled
   * turn holds no orphan process.
   */
  async call(r: {
    tool: string
    script: string
    args: Args
    line: Line
    caller: Line
    site: Hash
    by: string
    signal?: AbortSignal
    /** Fresh-input interrupt: fresh() reads whether input landed past the step's view; wait() subscribes to the caller line's wakes. */
    interrupt?: { fresh(): boolean; wait(cb: () => void): () => void }
  }): Promise<SyncExit> {
    const run = this.open({
      given: r.tool,
      owner: r.tool,
      script: r.script,
      args: r.args,
      line: r.line,
      site: r.site,
      by: r.by,
      detached: false,
    })

    let cancelBudget: (() => void) | undefined
    const budget = new Promise<'budget'>((res) => {
      cancelBudget = this.d.defer(this.d.budgets.sync, () => res('budget'))
    })
    let unwait: (() => void) | undefined
    const fresh = new Promise<'fresh'>((res) => {
      const i = r.interrupt
      if (!i) return
      const check = () => {
        if (i.fresh()) res('fresh')
      }
      unwait = i.wait(check)
      // Input may have landed between the step's view and this call —
      // the wait it would cut must never start.
      check()
    })
    const onAbort = () => this.kill(run, 'step cancelled by the operator')
    r.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const first = await Promise.race([run.done, budget, fresh])
      if (first !== 'budget' && first !== 'fresh') return first
      // The exit may land between the wait ending and this continuation
      // running — an exited run detaches to nothing; its result is ready.
      if (run.exited) return await run.done

      // The wait ended. Degrade — or, when the table is full, the run
      // cannot live on: a fresh-input cut then falls back to waiting (a
      // full table is no reason to shoot a healthy run), and only the
      // budget's own wall ends with the honest kill that says why.
      let why = first
      let detached = [...this.live].filter((x) => x.detached).length
      if (why === 'fresh' && detached >= this.d.budgets.procs) {
        const second = await Promise.race([run.done, budget])
        if (second !== 'budget') return second
        if (run.exited) return await run.done
        why = 'budget'
        detached = [...this.live].filter((x) => x.detached).length
      }
      if (detached >= this.d.budgets.procs) {
        this.kill(run, `the ${Math.round(this.d.budgets.sync / 1000)}s sync budget passed and the process table is full — killed`)
        return await run.done
      }
      const name = this.detach(run, r.tool, r.caller, r.by)
      return { out: run.out, died: false, detachedAs: name, cut: why === 'fresh' }
    } finally {
      cancelBudget?.()
      unwait?.()
      r.signal?.removeEventListener('abort', onAbort)
    }
  }

  /**
   * The detach: the anonymous callee becomes a named, leashed line — a
   * birth ref on the caller's line, the head registered at the current
   * tip, the coverage behind any input still unseen, the leash in the
   * table. From here the run is indistinguishable from a spawned one.
   */
  private detach(run: Run, tool: string, caller: Line, by: string): string {
    const { tape } = this.d
    const asked = `${tool}@${run.site.slice(0, 12)}`
    const name = tape.heads.has(asked) || this.byName.has(asked) ? `${asked}-${tape.blocks.length.toString(36)}` : asked
    caller.append('ref', { name, at: run.site }, by)
    run.line = new Line(tape, run.line.tip ?? run.site, name)
    run.name = name
    run.owner = name
    run.detached = true
    this.byName.set(name, run)
    if (!tape.coverageOf(name)) tape.setCoverage(name, this.coverageAt(run))
    tape.setLeash(name, run.site)
    return name
  }

  /**
   * Re-run what the register file still holds — work a crash cut short.
   * A run that finished before the crash left the closing signature (the
   * one liveness reader): its delivery re-lands without touching the
   * peripheral twice. An unfinished one re-opens and its unseen stdin
   * replays from the tape. At least once, never a lost reply. The
   * operator calls this once at start; a run already alive is skipped.
   */
  resume(): string[] {
    const { tape } = this.d
    const resumed: string[] = []
    for (const [name, site] of [...tape.leash]) {
      if (this.byName.has(name)) continue
      const call = tape.get(site)
      if (!call) {
        tape.dropLeash(name)
        continue
      }
      // Finished: the line signed its own closing before the crash.
      const bound = binding(tape, name)
      const ref = bound ? tape.get(bound) : undefined
      if (ref && closes(ref) === name) {
        const at = String((ref.payload as { at?: unknown }).at ?? '')
        const work = tape.get(at)
        const target = this.d.route(site)
        if (target !== null && work) {
          // The ending is a tape fact, re-read as laid: a fault
          // certificate (the ref's own target — a crash's biography IS
          // its fault) re-delivers quoting the corpse's last words when
          // it spoke them, or a crash-then-resume would bury the
          // traceback the live machine had surfaced; an ended
          // certificate (the ref's own first parent — the ref itself
          // binds the finished words) re-delivers the act's ending,
          // never "done"; bare last words re-deliver as done. ONE
          // composer (exitEnvelope) spells all of it, shared with
          // close().
          const failed = work.type === 'result' && (work.payload as { fault?: unknown })?.fault === true
          const p0 = ref.parents[0] ? tape.get(ref.parents[0]) : undefined
          const cert =
            p0?.type === 'result' &&
            String((p0.payload as { id?: unknown })?.id ?? '') === name &&
            (p0.payload as { fault?: unknown })?.fault !== true
              ? p0
              : undefined
          let words: Hash | undefined
          if (failed)
            for (const b of tape.trajectory(at)) {
              if (b.type === 'assistant' && b.by === name) {
                words = b.hash
                break
              }
              if (b.hash === site) break
            }
          const reason = String((work.payload as { output?: unknown })?.output ?? '')
          const exit: Exit = failed
            ? { kind: 'fault', reason, spoke: !!words }
            : cert
              ? { kind: 'ended', reason: String((cert.payload as { output?: unknown })?.output ?? '') }
              : { kind: 'done', spoke: work.type === 'assistant' }
          // The head retires FIRST so the landed hook can pay the
          // register; a delivery the store still refuses keeps the debt
          // for the next start — at least once, never a lost reply.
          tape.dropHead(name)
          this.d.land(target, exitEnvelope(name, exit), name, failed && words ? words : work.hash)
        } else {
          tape.dropLeash(name)
          tape.dropHead(name)
        }
        resumed.push(name)
        continue
      }
      const head = tape.heads.get(name)
      if (!head) {
        tape.dropLeash(name)
        continue
      }
      // THE one reader of the birth certificate (bornTo): the site's own
      // shape names the text, the table folds at the site, and the
      // address resolves AS OF the site — never today's binding, which
      // the birth ref itself re-bound to the site (the restart tape:
      // resume resolved the bridge's name into its own spawn site and
      // declared "text is gone" over a healthy script — then killed it).
      const { given, args, stream, at, seal } = bornTo(tape, site)
      const img = at ? imageAt(tape, at, seal ?? at) : { text: '', tools: {} }
      const script = img.text ? code(img.text) : undefined
      const line = new Line(tape, head, name)
      if (!script) {
        this.stillborn(name, given, line, site, `the text of "${given}" is gone or is not code — nothing left to re-run`)
      } else {
        const run = this.open({
          name,
          given,
          owner: name,
          script,
          args,
          line,
          site,
          by: call.by,
          detached: true,
          stream,
        })
        this.feed(name)
        void run
      }
      resumed.push(name)
    }
    return resumed
  }

  /**
   * stdin is the line's unseen input: everything foreign past the coverage,
   * oldest first, one line of text each — the reactive law with a process
   * for a stepper. The coverage commits at the write, and the write marks the
   * next settled chunk a RESPONSE: it delivers, the way an agent's
   * turn-reply does.
   */
  feed(name: string): void {
    const { tape } = this.d
    const run = this.byName.get(name)
    if (!run?.pipe) return
    // THE one walk (unseen): a process and a model must never disagree
    // on what a line's unseen stretch is.
    const pending = unseen(tape, name, run.line.tip, run.site).filter((b) => input(b, name))
    if (!pending.length) return
    pending.reverse()
    // The write IS the delivery, and the coverage advances with it: a process
    // that closed its stdin has declared it reads no more — unlike a
    // model's refused words, a refused pipe write is the process's own
    // choice, and replaying it could change nothing.
    for (const b of pending) {
      const text = quoteText(tape, b) ?? spoken(tape, b.hash) ?? stringify(b.payload)
      run.pipe.write(text.endsWith('\n') ? text : `${text}\n`)
    }
    run.owed = true
    tape.setCoverage(name, pending[pending.length - 1]!.hash)
  }

  /** End a run by the act: the process is killed, the exit is a lawful ending. */
  end(name: string): void {
    const run = this.byName.get(name)
    if (!run) return
    run.ended = 'ended by sys_kill'
    run.pipe?.kill()
  }

  /** The flood guard and the operator's cancel: a kill that names its reason. */
  private kill(run: Run, reason: string): void {
    run.flood = reason
    run.pipe?.kill()
  }

  /**
   * The open: seed once, aim the coverage past the seed (args entered through
   * argv and the environment, never through stdin), open the process, land what it
   * says. One io, every path: chunks land as the line's own blocks —
   * redacted at the boundary, metered against the flood budget — a chunk
   * answering stdin delivers at once, and the exit resolves an awaited
   * run or finishes a detached one.
   */
  private open(r: {
    name?: string
    given: string
    owner: string
    script: string
    args: Args
    line: Line
    site: Hash
    by: string
    detached: boolean
    stream?: boolean
  }): Run {
    const { tape } = this.d
    let finish!: Run['finish']
    const done = new Promise<{ out: string; died: boolean; reason?: string; how?: string }>((res) => {
      finish = res
    })
    const run: Run = {
      name: r.name,
      given: r.given,
      owner: r.owner,
      line: r.line,
      site: r.site,
      detached: r.detached,
      stream: r.stream,
      owed: false,
      landed: 0,
      chunks: 0,
      out: '',
      finish,
      done,
    }
    // The args echo is the RECORD of the ask (the bytes travel as argv and
    // $ARGS); an empty ask records nothing — a bare "{}" block is noise on
    // the eternal tape (three of them on the tg-bridge tape), not an ask.
    const opening = opens(r.args)
    if (run.line.tip === run.site && opening) run.line.append('user', opening, r.by)
    if (run.name && !tape.coverageOf(run.name)) tape.setCoverage(run.name, this.coverageAt(run))
    this.live.add(run)
    if (run.name) this.byName.set(run.name, run)

    const io = {
      chunk: (text: string) => {
        // A condemned run lands nothing further: the kill (an end act, a
        // flood, the operator's cancel) is the boundary — bytes a dying
        // process still pumps through the pipe's buffers must not grow
        // the tape past the act that ended it.
        if (run.exited || run.ended || run.flood) return
        const t = this.d.redact(text)
        if (!t) return
        run.out += t
        run.landed += t.length
        // A daemon spinning on one poison message repeats one line
        // forever, and every repeat delivered as fresh mail woke the
        // spawner into a storm (the poison-outbox tape: ~20 identical
        // HTTP 400 frames, seven sync waits cut, seven stray lines
        // spawned by the cuts). An identical consecutive chunk is
        // provably zero new information: the first stands, repeats are
        // counted, and the count lands as one statement when a distinct
        // chunk — or the exit — breaks the run. Every char still meters
        // the pipe budget, so a spinning daemon stays bounded.
        if (t === run.last) {
          run.dups = (run.dups ?? 0) + 1
          if (run.landed > this.d.budgets.pipe)
            this.kill(run, `its output passed the ${this.d.budgets.pipe} char budget — killed`)
          return
        }
        try {
          if (run.dups) {
            run.line.append('assistant', repeated(run.dups), run.owner)
            run.dups = 0
          }
          const g = gist(t)
          run.streak =
            run.last !== undefined && g !== undefined && g === gist(run.last) ? (run.streak ?? 0) + 1 : 0
          const b = run.line.append('assistant', t, run.owner)
          run.last = t
          run.chunks++
          if (run.detached && run.name && run.stream) {
            // PER-FRAME DELIVERY: the spawn NAMED its target, so every
            // settled chunk is mail — a pushing daemon (a poller, a
            // bridge) wakes its reader per frame instead of pushing into
            // silence (the tg-in tape: "every update delivers me a
            // block" was a false belief — frames landed silently and
            // nobody woke). One envelope per grace window, pointing at
            // the newest words; the exit's own delivery covers the last
            // pending frame. A STAMPED-REPEAT streak earns thinning
            // attention (due): the 409-conflict tape's timestamped
            // poison woke its reader per repeat for eight minutes —
            // every frame still lands, an answer to stdin always
            // delivers, but an unprompted repeat's wake comes at the
            // powers of two, then every 64th.
            run.frameAt = b.hash
            const wanted = run.owed || due(run.streak)
            run.owed = false
            if (wanted && !run.frame) {
              const name = run.name
              run.frame = this.d.defer(SETTLE_MS, () => {
                run.frame = undefined
                if (!run.exited && !run.ended && !run.flood)
                  this.d.land(this.d.route(run.site), { head: chunkHead(name) }, name, run.frameAt!)
              })
            }
          } else if (run.detached && run.owed && run.name) {
            run.owed = false
            this.d.land(this.d.route(run.site), { head: chunkHead(run.name) }, run.name, b.hash)
          } else if (run.detached && run.name && run.chunks === 1) {
            // The ANNOUNCEMENT: the first settled words of a run that
            // keeps running deliver — a daemon's "ready" reaches its
            // spawner without a poll. The grace (one settle window, the
            // pipe contract's own number) lets a one-shot's exit outrun
            // it and speak for the same words instead: one envelope,
            // never two.
            const name = run.name
            const at = b.hash
            run.announce = this.d.defer(SETTLE_MS, () => {
              if (!run.exited && !run.ended && !run.flood)
                this.d.land(this.d.route(run.site), { head: chunkHead(name) }, name, at)
            })
          }
        } catch {
          // A refused write loses no bytes for an awaited caller — `out`
          // still carries them; a detached run's tape is the only channel,
          // and the exit's delivery will still say how the run ended.
        }
        if (run.landed > this.d.budgets.pipe)
          this.kill(run, `its output passed the ${this.d.budgets.pipe} char budget — killed`)
      },
      exit: (e: { code: number | null; cause?: string }) => {
        if (run.exited) return
        // The pending repeat count is part of the record — flushed before
        // the exit closes the line, so the tape states how long the last
        // line spun; the exit's own delivery then covers it.
        if (run.dups) {
          try {
            run.line.append('assistant', repeated(run.dups), run.owner)
          } catch {
            // A refused write loses only the count; the exit still lands.
          }
          run.dups = 0
        }
        run.exited = e
        // The exit speaks for the words the announcement — or the
        // pending frame — had not yet delivered: one envelope per fact.
        run.announce?.()
        run.frame?.()
        const died = !run.ended && (e.code !== 0 || run.flood !== undefined)
        const reason = run.ended ?? run.flood ?? e.cause ?? (e.code === 0 ? undefined : `exit code ${e.code}`)
        if (run.detached) this.close(run, died, reason)
        this.live.delete(run)
        if (run.name) this.byName.delete(run.name)
        run.finish({ out: run.out, died, reason, how: run.pipe?.how })
      },
    }
    // The identity handed to the peripheral is the run's OWN name — the
    // line for a detached run, the tool for a call — so whatever the world
    // reflects back (a traceback's File, a ps listing) is an address the
    // tape resolves; `given` stays what the caller wrote, for the record.
    run.pipe = this.d.peripheral.open(r.owner, r.script, r.args, io)
    return run
  }

  /** A leashed run whose text is gone: it ends the way a dead run ends. */
  private stillborn(name: string, given: string, line: Line, site: Hash, reason: string): void {
    const run: Run = {
      name,
      given,
      owner: name,
      line,
      site,
      detached: true,
      owed: false,
      landed: 0,
      chunks: 0,
      out: '',
      finish: () => {},
      done: Promise.resolve({ out: '', died: true, reason }),
    }
    this.close(run, true, reason)
  }

  /**
   * The detached ending, at the exit: the fault (if any) lands on the
   * line, the line SIGNS ITS CLOSING — the ref binding its own name, the
   * one signature every reader recognizes, laid before the delivery so a
   * crash between the two re-delivers without re-running — then the
   * delivery lands on the route and the leash clears only once it is ON
   * the tape. Never a thrown escape: a refused write leaves the debt
   * standing, and the next start's resume() pays it.
   */
  private close(run: Run, died: boolean, reason?: string): void {
    const { tape } = this.d
    const name = run.name
    if (!name) return
    try {
      // The corpse's last words, found BEFORE the fault lands on the
      // line: the newest words the run itself said. A blind "exit code
      // 1" with the traceback one block below is how graves get exhumed
      // three times (the three-deaths tape: the same FileNotFoundError,
      // invisible in the notice, guessed at across two respawns).
      let words: Hash | undefined
      for (const b of tape.trajectory(run.line.tip)) {
        if (b.type === 'assistant' && b.by === run.owner) {
          words = b.hash
          break
        }
        if (b.hash === run.site) break
      }
      let at = run.line.tip ?? run.site
      if (died) {
        // The call manifest rides the corpse: which convention the args
        // arrived in is exactly what a usage-fault reader needs to see.
        const how = run.pipe?.how ? `\n${this.d.redact(run.pipe.how)}` : ''
        run.line.append(
          'result',
          { id: name, name: run.given, output: `${reason ?? 'died'}${how}`, fault: true },
          name,
        )
        // A crash's biography IS its fault: the closing ref binds it.
        at = run.line.tip ?? run.site
      } else if (run.ended) {
        // The ending certificate: an act's ending is a tape fact like a
        // fault's, laid as the closing ref's own first parent — a crash
        // between the closing and the delivery re-delivers the TRUE
        // ending (resume once knew no ended, and a killed run
        // re-delivered as done). The ref still binds the finished WORDS:
        // a name answers its biography, never a bureaucratic notice.
        run.line.append('result', { id: name, name: run.given, output: reason }, name)
      }
      run.line.append('ref', { name, at }, name)
      tape.dropHead(name)
      const target = this.d.route(run.site)
      if (target !== null) {
        // A clean exit that still carries a reason (a survivor killed
        // with the group) states it on the envelope — the ending never
        // swallows what the peripheral knows. ONE composer spells it
        // (exitEnvelope) for this writer and resume()'s alike. The run
        // register clears when the delivery LANDS (the landed hook) —
        // never here: a store that refused the quote leaves the debt
        // standing for the re-land, or for the next start's resume().
        const exit: Exit = died
          ? { kind: 'fault', reason: reason ?? 'died', spoke: !!words }
          : run.ended
            ? { kind: 'ended', reason: reason ?? run.ended }
            : { kind: 'done', reason, spoke: !!run.chunks }
        this.d.land(target, exitEnvelope(name, exit), name, died && words ? words : at)
      } else tape.dropLeash(name)
    } catch {
      return
    }
  }

  /**
   * A conservative coverage for a line without one: the newest block the run
   * itself answers for — its own words, or its seed (the args entered
   * through the environment). Everything at or before it is covered;
   * anything foreign past it is stdin the next feed writes.
   */
  private coverageAt(run: Run): Hash {
    const { tape } = this.d
    for (const b of tape.trajectory(run.line.tip)) {
      if (b.by === run.owner || b.parents[0] === run.site || b.hash === run.site) return b.hash
    }
    return run.line.tip ?? run.site
  }
}
