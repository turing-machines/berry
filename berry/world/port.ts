import type { Hash } from "../tape/hash.ts"
import type { Block, Content, Draft } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
import type { Processor } from "../processor/processor.ts"
import { momentOf, unansweredTrap } from "../processor/fold.ts"
import { closeDrafts, failure } from "../processor/instructions.ts"
import type { Clock } from "./clock.ts"
import { stamped } from "./clock.ts"

/**
 * A port (§8): the world writing onto the tape — in the same format the
 * machine's own traps use, so the record reads in one vocabulary whoever
 * the author was; authorship rides in provenance. Ports and the step are
 * the only writers (§12.4). Registers are not written here: power-on is
 * the machine's own power-on — a register write, not a record.
 */
/** The port's charity, spelled once: bare words are one text part. */
const partsOf = (content: Content | string): Content =>
  typeof content === "string" ? [{ kind: "text", text: content }] : content

export class Port {
  private readonly processor: Processor
  /** The world's clock (world/clock.ts), seated by the composition: the
   * port stamps the local world's words with the moment's second face;
   * unwired, it stamps nothing — a lawful machine with no time sense. */
  private readonly clock: Clock | undefined

  constructor(processor: Processor, clock?: Clock) {
    this.processor = processor
    this.clock = clock
  }

  /** Land standing data on the tape: a data record belongs to no trace and
   * queues nowhere — inert until fetched, readable by address, referenced
   * by pins; landing twice is one block (§2.1). The address is the return. */
  place(content: Content | string): Hash {
    return this.landOne(draftOf({ kind: "data", content: partsOf(content) }, "world"))
  }

  /** One record's landing, its address the return: the tape mints exactly
   * one block per draft (commit throws otherwise) — place and deliver
   * read their address here, never re-checking the arbiter's own law. */
  private landOne(draft: Draft): Hash {
    return (this.land([draft])[0] as Block).id
  }

  /** Land a closure bundle: pre-composed records, leaves before roots (an
   * edge can only point at what is written). Standing data lands QUIET —
   * it activates nothing; an input among the drafts activates (§6), and
   * a CLOSED trace takes no input, whoever composed it — the one
   * spelling of that law: the local composer (deliver) and the door's
   * bundles refuse through here. Idempotent: identical records collapse. */
  land(drafts: readonly Draft[]): readonly Block[] {
    if (drafts.some((draft) => draft.body.kind === "input") && this.processor.state().chain.status !== "open") {
      throw new Error("port: the machine is closed — the trace stays readable but takes no input")
    }
    return this.processor.commit(drafts)
  }

  /** Deliver an input — the write is the activation (§6); authorship rides
   * in provenance: this port admits the world, and — verified at the
   * door — its peers, whose words wear `process`: an external machine
   * spoke, and the trace says so. A record is an EVENT (§2.1): the input
   * leads with the edge of the moment it arrived at — the last queued
   * input, else the chain's tip — so the same words at two moments are
   * two events, never one collapsed block — and CARRIES the moment's
   * second face, the clock's reading, as its leading `{ at }` when a
   * clock is seated (world/clock.ts: the port is the hand nearest the
   * local world's event). The address is the return: a deliverer that
   * must NAME the event (a revival binds its record as the session's id)
   * reads it here, never re-spelling the moment. */
  deliver(content: Content | string, author: "world" | "process" = "world"): Hash {
    const moment = momentOf(this.processor.state().chain)
    return this.landOne(draftOf({ kind: "input", content: stamped(partsOf(content), this.clock) }, author, ...(moment === undefined ? [] : [moment])))
  }

  /** The console interrupt (§8): the operator cuts the RUNNING turn — a
   * world-authored watchdog output lands consuming the queue (the cut is
   * the answer to those words; they stand drawn on the tape), the
   * in-flight completion aborts, and its late commit loses the arbiter
   * race. A trap held unanswered is a HANDLER in flight: the cut reaches
   * it through the turn's lifetime signal and the step pairs the taught
   * fault — the pairing law stays total, the port lands nothing (a live
   * 120s run once held the machine mute and uncuttable). An idle machine
   * and a closed trace refuse: there is nothing to cut. Three hands may
   * cut a turn, and provenance tells them apart — the vendor's (model),
   * the supervisor's (processor), the operator's (world). */
  interrupt(): boolean {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const state = this.processor.state()
      if (state.chain.status !== "open") return false
      if (unansweredTrap(this.processor.read, state.chain) !== undefined) {
        this.processor.interrupt() // best effort: the ack is the ask — the step's pair is the truth
        return true
      }
      if (!this.processor.owes(state)) return false
      const cut = draftOf(
        {
          kind: "output",
          completion: {
            stop: "watchdog",
            content: failure("operator_interrupt", {
              hint: "the operator cut this turn; the words it consumed stand drawn on the tape — nothing is lost, and the machine idles until the world writes",
            }).content,
          },
        },
        "world",
        ...(state.chain.tip === undefined ? [] : [state.chain.tip]),
        ...state.chain.inputQueue,
      )
      try {
        this.processor.commit([cut], { tip: state.chain.tip })
      } catch {
        continue // the arbiter chose the turn's own commit — re-read and re-judge
      }
      this.processor.interrupt() // best effort: free the wire now, not at the patience
      return true
    }
    return false
  }

  /** Close from the world (§8): the same atomic trap/result pair the
   * machine's own gesture leaves, composed by the one composer, wearing
   * world provenance — one close mechanism, and it is a port act (§12.4). */
  close(): void {
    const chain = this.processor.state().chain
    if (chain.status !== "open") return
    this.processor.commit(closeDrafts(chain.tip, "world"), { tip: chain.tip })
  }
}
