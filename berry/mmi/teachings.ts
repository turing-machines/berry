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
 * adoption gesture beside the inertness (told just "no binding", a live
 * machine rebuilt from scratch a tool whose working implementation sat
 * addressable inside the closure it had just received), and, when
 * binding records rode inside, the re-emission teaching with the §8
 * target fact (a movable name inside a record does not travel).
 */
export const closureArrivalNote = (hasBindings: boolean): string =>
  "A closure bundle landed inert — no name, no binding, no head references it — " +
  "but every block inside is addressable: sys_read a root to open its chain, and " +
  "adopt content by addressing it (sys_ref names a block, sys_bind wires a tool), " +
  "never by rebuilding what the closure already carries. The roots follow as parts." +
  (hasBindings
    ? " Binding records rode inside, listed under bindings. A binding is trajectory-local " +
      "and never takes effect from an import: sys_read a record and re-emit its shape " +
      "as your own sys_bind to adopt the wiring. An entry's target names the " +
      "implementation block the source wiring ran — a movable name inside a record does " +
      "not travel: sys_ref the target under your own name, then bind address to that name."
    : "")
