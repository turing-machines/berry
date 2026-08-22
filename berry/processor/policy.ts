import type { Json } from "../tape/hash.ts"
import type { Draft } from "../tape/block.ts"
import type { Configuration, State } from "./state.ts"

/**
 * THE ONE CHOICE SEAM (§9; Hydra 1975 — policy apart from mechanism).
 * The loop sequences; what it decides at its one point of choice is not
 * its own: a DISPATCHER, installed by the composition the way OS/360
 * installed its vectors and timer values. The bare processor runs on the
 * defaults — a hardwired dispatcher, not a second branch of the loop.
 */

/** THE DECISION IS A SUM: one commit | one cycle | true idle. No
 * precedence rule is representable by the type. The commit branch is
 * drafts and only drafts — a commit moves the fold, and the next look
 * yields the next decision; it carries no register writes: the dispatcher
 * writes its own files through the one road, writeRegister. The run
 * branch is the COMPLETE configuration: the dispatcher sees the spine in
 * the State and pronounces the instantaneous description whole — a
 * "configuration without a spine" was expressible, hence sugar. */
export type Dispatch = Readonly<{ commit: readonly Draft[] }> | Readonly<{ run: Configuration }> | undefined

/** The dispatcher's operand is the State and only the State: the ports
 * (read, scan) are WIRING, closed over at installation — a supervisor
 * soldered onto the bus; only the state latches on consultation. A
 * separate "dispatcher's view" type would be expressible by composition
 * and wear another floor's word. */
export type Dispatcher = (state: State) => Dispatch | Promise<Dispatch>

/** The diagnostic port (JTAG): the loop's word on what it did not record. */
export type Telemetry = (fault: string, detail: Readonly<{ [key: string]: Json }>) => void

/** What the composition installs: the watchdog's slice (cycles per turn),
 * the dispatcher, the telemetry, the carrier's retry base. Nothing else is
 * a choice. */
export type Policy = Readonly<{ budget?: number; dispatch?: Dispatcher; telemetry?: Telemetry; backoffMs?: number }>
