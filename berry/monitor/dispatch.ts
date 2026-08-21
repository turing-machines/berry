import type { Hash } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Chain } from "../processor/chain.ts"
import { contextTagOf, queueSliceOf, unansweredTrap, walkWindow } from "../processor/chain.ts"
import type { Dispatch, Dispatcher, IdleAct, Run } from "../processor/policy.ts"
import type { RegisterWrite } from "../processor/registers.ts"
import type { AttachedThread } from "./monitor.ts"
import { attachEventOf, attachedReturn, attachedThreads, processOf } from "./monitor.ts"

/**
 * THE DISPATCHER (§13; OS/360 MVT, 1967) — a monitor program at the
 * loop's point of choice: which thread's cycle runs next. Width 1 — the
 * multiprogramming rung: cycles interleave turn by turn on the one tape,
 * the turn is the quantum, and overlapped completions (SMP, the commit
 * rebase) are the named next step. Everything derives from the tape —
 * the attach results file the threads, the tags slice the queue, the
 * end-of-task is the dispatcher's own act, exactly where OS/360 kept it
 * — so power-off loses nothing: the first look after power-on reads the
 * same threads out of the medium. Fairness is a rotor over the runnable
 * set (round-robin), volatile like any policy.
 */

/** One thread's derived facts: its newest chain record and its queue
 * slice. The tip walk reads the one global chain and takes the first
 * record wearing the thread's tag — O(window), like every look. */
const factsOf = (read: BlockReader, chain: Chain, spawn: Hash | undefined): Readonly<{ tip: Block | undefined; queue: readonly Hash[] }> => {
  let tip: Block | undefined
  for (const frame of walkWindow(read, chain.tip, undefined)) {
    if (contextTagOf(read, frame.block) !== spawn) continue
    tip = frame.block
    break
  }
  return { tip, queue: queueSliceOf(read, chain.inputQueue, spawn) }
}

/** A thread with work: a queued input, or a continuation (its newest
 * record is a result — the model's answer is outstanding). */
const runnableFacts = (facts: Readonly<{ tip: Block | undefined; queue: readonly Hash[] }>): boolean =>
  facts.queue.length > 0 || facts.tip?.body.kind === "result"

/** The writes that materialize an attached thread's row from its image —
 * the monitor's entry, handed to the mechanism as init: the declaration,
 * the visibility cursor, the image's own mask (a fresh row's baseline),
 * and `returned` as the block the attacher stood on (the inheritance
 * road: load it to read what came before). No `caller`: no frame was
 * saved — an attached thread returns by message, never by transfer. */
const initOf = (read: BlockReader, thread: AttachedThread): readonly RegisterWrite[] | undefined => {
  const held = read(thread.image)
  const image = held === undefined ? undefined : processOf(held.body)
  if (image === undefined) return undefined
  const event = attachEventOf(read, thread.spawn)
  const origin = event === undefined ? undefined : read(event.call)?.parents[0]
  return [
    { name: "system", block: image.system ?? null },
    { name: "after", block: image.after ?? null },
    ...(origin === undefined ? [] : [{ name: "returned", block: origin }]),
    ...(image.tools === undefined ? [] : [{ name: "tools" as const, tools: image.tools }]),
  ]
}

/** The production dispatcher. The base thread (row "", the untagged
 * stream) is a candidate beside every live attached thread; ended
 * threads return by the dispatcher's own act and their rows drop. */
export const dispatcherOf = (): Dispatcher => {
  let rotor = 0
  return ({ read, scan, chain, threads: rows }): Dispatch | undefined => {
    // a dangling trap pairs before anything steps — recovery's domain,
    // never a schedule's (the pairing law is total)
    if (chain.status !== "open" || unansweredTrap(read, chain) !== undefined) return undefined
    const threads = attachedThreads(read, scan())
    const live = threads.filter((held) => !held.ended)
    // ended threads whose rows still stand: drop the volatile cache
    const drop = rows.filter((row) => row !== "" && !live.some((held) => (held.spawn as string) === row))
    const acts: IdleAct[] = []
    const candidates: Run[] = []
    for (const thread of live) {
      const facts = factsOf(read, chain, thread.spawn)
      if (runnableFacts(facts)) {
        const init = rows.includes(thread.spawn as string) ? undefined : initOf(read, thread)
        if (init === undefined && !rows.includes(thread.spawn as string)) continue // an unreadable image cannot run
        candidates.push({ thread: thread.spawn as string, spawn: thread.spawn, consume: facts.queue, ...(init === undefined ? {} : { init }) })
      } else if (facts.tip?.body.kind === "output" && facts.tip.body.completion.stop !== "trap") {
        // fell off its end (halt — or the supervisor's own cut with
        // nothing queued): the end-of-task returns it to its attacher
        acts.push(attachedReturn(read, chain, thread, facts.tip))
      }
    }
    // the returns commit first: the next look schedules the attacher
    // with the value already in its queue
    if (acts.length > 0) return { acts, ...(drop.length === 0 ? {} : { drop }) }
    // THE FOREGROUND FIRST (CTSS, 1961: interactive before batch): the
    // base thread is the operator's own — its runnable cycle preempts
    // the rotor, so a word to the machine answers within one turn of
    // whatever is in flight. No starvation the other way: the base
    // answers and rests; the attached threads carry the long work.
    // Measured: an operator's note once waited out a researcher's whole
    // multi-turn stretch under plain round-robin.
    const base = factsOf(read, chain, undefined)
    if (runnableFacts(base)) return { run: { thread: "", consume: base.queue }, ...(drop.length === 0 ? {} : { drop }) }
    if (candidates.length === 0) return drop.length === 0 ? undefined : { drop }
    const pick = candidates[rotor % candidates.length] as Run
    rotor += 1
    return { run: pick, ...(drop.length === 0 ? {} : { drop }) }
  }
}
