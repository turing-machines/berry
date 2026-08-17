/**
 * The machine's one time sense (§10.14). Composition wires the host
 * clock; witnesses pass fixed readings — a reading is data, so the
 * brief's rendering stays pure and pins exactly. Time never enters
 * block identity: no machine timestamp rides in payload, provenance or
 * parents, so two fresh boots of one seed stay byte-identical (§5.13)
 * and identical content keeps collapsing (§17 Priors 5).
 */
export type ClockReading = Readonly<{ epochMs: number; offsetMinutes: number }>

export type Clock = () => ClockReading
