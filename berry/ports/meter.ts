import type { ModelRef, ModelUsage } from "./model.ts"

/**
 * The Meter port (§10.20): the machine meters, composition prices. The
 * machine's duties are fixed — report every pass's provider-stated
 * usage the moment the stream ends (spent tokens are spent even when
 * the commit later fails), consult the gate before spending again,
 * state the reading where the model looks (§10.14 gauge) and where
 * surfaces look (GET /usage) — while the unit, the ceiling, the
 * seeding and any external billing service are the composition's
 * policy behind this one interface. An absent meter is a lawful
 * unmetered machine (embedded rigs, variant-1 self-hosting without a
 * ceiling).
 */
export type MeterReading = Readonly<{
  /** Accumulated spend in the meter's own unit. */
  spent: number
  /** The ceiling in the same unit; null meters without limiting. */
  budget: number | null
  /** The unit's name, shown wherever the reading is stated. */
  unit: string
}>

export interface Meter {
  /** One pass's provider-stated usage, reported at stream end. */
  record(model: ModelRef, usage: ModelUsage): void
  reading(): MeterReading
}

/** §10.20: the gate — a budgeted meter at or past its ceiling. */
export const exhausted = (reading: MeterReading): boolean =>
  reading.budget !== null && reading.spent >= reading.budget
