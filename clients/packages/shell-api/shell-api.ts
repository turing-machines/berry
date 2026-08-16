/**
 * The shell seam (research/glass-market.md §2): the ONE coupling
 * point between the product UI and a native shell. A shell
 * (clients/desktop) implements this contract in its preload and exposes
 * it as `window.berryShell`; hosted web and mobile simply have none.
 * The product gates on CAPABILITIES, never on platforms — the
 * Expensify grave: a desktop that merely duplicates the web dies, so
 * the desktop delta must be exactly the capabilities listed here.
 */

export type ShellCapabilities = Readonly<{
  /** The shell hosts attach-road views as in-dock panes
   * (WebContentsView + a per-pane CDP facade on the machine's attach
   * wire). When true, `attach` below is present. */
  attachHost: boolean
  /** §12.13: the shell's announced attach OFFER — the opaque name the
   * machine reserves views to and this shell states on the host wire;
   * the glass hosts exactly the views reserved to it and no other
   * (which client presents is the reservation's, never timing's). */
  attachOffer: string
  /** The offer's wire and presentation as announced — opaque facts. */
  attachWire: string
  attachPresentation: string
}>

/** A pane rectangle in window content coordinates (CSS px). */
export type PaneBounds = Readonly<{ x: number; y: number; width: number; height: number }>

/** What the shell tells the product about a hosted pane: the focus
 * holder as the machine states it (§12.12 — evidence, never a
 * claim), the end of the view's life, and the hosted CONTENT's own
 * title — client-side chrome that never touches the machine or the
 * record (the seat's label is the machine's; what sits in the seat
 * names itself here). */
export type AttachPaneEvent =
  | Readonly<{ url: string; kind: "status"; holder?: "user" | "model" | null }>
  | Readonly<{ url: string; kind: "ended" }>
  | Readonly<{ url: string; kind: "title"; title: string }>

/** The pane's stable identity for the shell's NATIVE session memory
 * (last address, beside the persist partition's logins): `line` is the
 * record line the product is bound to (§5.13 — a different line drops
 * every held address), `name` the product's stable pane name within
 * it (head + view title). The machine never sees any of it. */
export type PaneSession = Readonly<{ line: string; name: string }>

export type ShellAttach = Readonly<{
  /** Host the attach view whose HOST wire lives at `url` as an
   * in-dock pane at `bounds`; with a `session`, the pane wakes on the
   * last address it stood at under that identity instead of the start
   * page. Resolves ok:false with the reason when the wire or the pane
   * cannot open. */
  host: (url: string, bounds: PaneBounds, session?: PaneSession) => Promise<Readonly<{ ok: boolean; error?: string }>>
  /** Move/resize the pane — the renderer owns the rectangle. */
  place: (url: string, bounds: PaneBounds) => void
  /** Release the pane: the wire closes, the machine learns departure. */
  release: (url: string) => void
  /** Pane events; returns the unsubscribe. */
  onEvent: (handler: (event: AttachPaneEvent) => void) => () => void
}>

export type BerryShell = Readonly<{
  shell: "berry-desktop"
  version: string
  capabilities: ShellCapabilities
  /** Present only when the shell's machine address was EXPLICITLY
   * chosen (--machine / BERRY_URL / persisted config) — the first
   * rung of the server-url resolution ladder (docs/OVERVIEW.md). */
  machineUrl?: string
  /** The host system's language preference (BCP-47) — the shell's own
   * locale APIs; a sandboxed page's navigator.language answers the
   * bundle's locale, not the user's. */
  locale?: string
  /** The glass HANDS its RESOLVED appearance to the shell (§12.2's
   * gesture at the shell seam) so the native window chrome — the
   * caption buttons on the hidden title bar — wears the same sky as
   * the page: the user's pinned theme, or the system's while
   * "system" stands, with the chrome colors computed from the ONE
   * palette (the shell never learns the design system). Fire-and-
   * forget: a shell without native chrome to recolor ignores it. */
  theme?: (appearance: Readonly<{ scheme: "light" | "dark"; background: string; ink: string }>) => void
  attach?: ShellAttach
}>

/** The one reader — a missing or malformed face reads as "no shell",
 * so every capability check degrades to the hosted-web behavior. */
export const shellOf = (): BerryShell | undefined => {
  const held = (globalThis as { berryShell?: BerryShell }).berryShell
  if (held === undefined || held.shell !== "berry-desktop" || typeof held.version !== "string") return undefined
  return held
}
