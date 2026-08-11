/**
 * Model-facing teachings (§17): the standing wordings Machine lands as
 * evidence or input. Wording lives in MMI; the mechanisms that carry it
 * (ingress, the failure ladder) stay Machine's and add no semantics.
 */

/** §10.13: the one act that can change a failed pass — lands inside the
 * teaching input the ladder enqueues. */
export const FAILED_PASS_ACT = "this window produced nothing that settles; change something — answer in words, make a lawful call, or close"

/**
 * §5.6/§7.1: the arrival note beside a landed closure — teaches the
 * adoption gesture beside the inertness (told just "no entry", a live
 * machine rebuilt from scratch a tool whose working implementation sat
 * addressable inside the closure it had just received), and, when store
 * records rode inside, the re-emission teaching with the §8 target fact
 * (a key inside an imported record does not travel).
 */
export const closureArrivalNote = (hasEntries: boolean): string =>
  "A closure bundle landed inert — no key, no head references it — " +
  "but every block inside is loadable: sys_load a root by its block id to open its chain, and " +
  "adopt content by loading what stands and storing it under your own key, " +
  "never by rebuilding what the closure already carries. The roots follow as parts." +
  (hasEntries
    ? " Store records rode inside, listed under store. An entry is trajectory-local " +
      "and never takes effect from an import: sys_load its record for the shape, " +
      "sys_load its target — the implementation block the source wiring actually " +
      "ran — to put it in focus, then sys_store the same shape under your own key."
    : "")
