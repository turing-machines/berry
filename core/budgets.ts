/**
 * The machine's contract numbers — every bound the machine enforces, in
 * one place. A budget is a NUMBER, never a mechanism: the organs enforce
 * it (the step loop, the window walk, the pipe leash, the focus), the
 * protocol speaks the gauge, and this module only states how much.
 * Substrate, like ports: the mechanics and the ACI both read it, so it
 * lives below both — the way SETTLE_MS lives in the pipe contract itself.
 */

export type Budgets = {
  window: number // total window budget, characters
  block: number // single block budget before clipping
  mediaItems: number // data blocks of the current exchange materialized as bytes for the model
  mediaBytes: number // base64 characters of materialized media a step may carry, across all items
  turnSteps: number // steps a turn may take
  toolSteps: number // steps a called tool may take
  depth: number // call nesting
  procs: number // peripheral processes alive at once
  lines: number // lines this machine steps at once, the root included
  sync: number // ms a synchronous code call is awaited before it detaches — named, leashed, watched
  pipe: number // chars one process may land on its line before it is killed for flooding
  rewake: number // ms before an infrastructure-killed turn re-earns its wake; doubles while the weather lasts, capped at 16x
}

export const BUDGETS: Budgets = {
  window: 60_000,
  block: 4_000,
  mediaItems: 3,
  mediaBytes: 4_000_000, // ≈3 MB of raw bytes — several screenshots, never a runaway upload
  turnSteps: 64,
  toolSteps: 64,
  depth: 4,
  procs: 8,
  lines: 8,
  sync: 120_000,
  pipe: 256_000,
  rewake: 30_000,
}
