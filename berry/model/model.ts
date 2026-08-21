import type { Json } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import type { Context } from "../processor/compile.ts"

/**
 * The compute organ (§1): context → completion — in Turing's frame the
 * machine's FINITE CONTROL (the table that decides what to write and
 * whether to halt), in von Neumann's frame the CA, the arithmetic organ the
 * LLM era calls the model (the ALU of this machine, roughly). The loop
 * that sequences it is the processor's (processor/loop.ts), not this
 * organ's. Designed stochasticity lives in the sampler; its operands
 * (temperature) are configured at composition from the catalog; the machine's
 * determinism laws are about compilation, never about sampling (§2.3).
 *
 * This is the port alone; configured organs live in adapters (openai,
 * openrouter, scripted).
 */

export interface Model {
  /** The optional signal is the console interrupt's hand: an aborted
   * completion throws, and the loop discards the turn — the model honors
   * it or ignores it; the arbiter race stays the correctness fence. */
  complete(context: Context, signal?: AbortSignal): Promise<Completion>
}

/**
 * THE TRANSIENT — the cycle in flight, watched (research/streaming.md):
 * the organ speaks its pass as it forms, and a configured watch hears it;
 * the loop's word on a pass that could not run rides the same channel.
 * Never a commit path: the record is what the model's fold assembled and
 * the step appended; what the watch heard is withdrawable — a reader
 * draws it provisionally and replaces it with the record (the tape is
 * the one truth). What the tape DOES see — a queued input, a trap standing
 * under its running handlers, the halt — is read off the tape, never
 * repeated here. The events carry no turn: the endpoint that forwards them
 * tags the tip the cycle stands on.
 */
export type StreamEvent =
  /** The pass began: the request is on the wire and no token has come —
   * the pre-flow window (time to first token), the one stretch the tape
   * cannot tell from idle. */
  | Readonly<{ kind: "start" }>
  | Readonly<{ kind: "delta"; text: string }>
  /** The model reasons before speaking: the volume is the one sign of
   * life while no words come — never a record, never page text. */
  | Readonly<{ kind: "reasoning"; chars: number }>
  /** The model's stream closed whole; the record follows on the tape. */
  | Readonly<{ kind: "done" }>
  /** The stream tore or was cut: nothing commits — the transient is withdrawn. */
  | Readonly<{ kind: "abort" }>
  /** The loop's word on a pass that could not run or was cut — a carrier
   * backoff, the operator's interrupt, an irreducible overflow: nothing
   * commits, and the watch hears why (the composition fans the loop's
   * diagnostics tap into the transient). */
  | Readonly<{ kind: "fault"; fault: string; detail: Readonly<{ [key: string]: Json }> }>

export type Listener = (event: StreamEvent) => void

/** The one fan-out from every model's transient to whoever watches — the
 * composition configures `watch` into the models and hands `subscribe` to the
 * endpoint; a listener that throws never breaks a pass. */
export const emitter = (): Readonly<{ emit: Listener; subscribe: (listener: Listener) => () => void }> => {
  const listeners = new Set<Listener>()
  return {
    emit: (event) => {
      for (const listener of listeners) {
        try {
          listener(event)
        } catch {
          /* a watcher's fault is the watcher's */
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
