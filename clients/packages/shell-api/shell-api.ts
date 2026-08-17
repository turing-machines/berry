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
  /** The shell hosts attach-road views as in-dock panes (a DOM
   * `<webview>` guest + a per-pane CDP facade on the machine's attach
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

/** What the shell tells the product about a bound pane: the focus
 * holder as the machine states it (§12.12 — evidence, never a
 * claim) and the end of the view's life. The hosted content's title
 * is the DOM's own business now — the <webview> element speaks it
 * directly to the page. */
export type AttachPaneEvent = Readonly<{ url: string; kind: "status"; holder?: "user" | "model" | null }> | Readonly<{ url: string; kind: "ended" }>

/** The pane's stable identity for the shell's NATIVE session memory
 * (last address, beside the persist partition's logins): `line` is the
 * record line the product is bound to (§5.13 — a different line drops
 * every held address), `name` the product's stable pane name within
 * it (head + view title). The machine never sees any of it. */
export type PaneSession = Readonly<{ line: string; name: string }>

export type ShellAttach = Readonly<{
  /** THE GUEST LIVES IN THE DOM: the product renders the pane as a
   * <webview> element (it composites INSIDE the page — the settings
   * sheet z-indexes above it; a hidden tab is a zero-sized element,
   * content and audio intact), then binds the machine's HOST wire at
   * `url` to that guest by its webContents id. The shell owns what
   * the DOM cannot: the wire, the CDP drive facade, the hand sense,
   * the native session memory. Rebinding a url replaces the standing
   * binding; a destroyed guest closes the wire and the machine learns
   * departure. */
  connect: (url: string, webContentsId: number, session?: PaneSession) => Promise<Readonly<{ ok: boolean; error?: string }>>
  /** The address a fresh guest wakes on: the remembered last address
   * under the product's identity, or the shell's start page — the
   * product never needs to know either. */
  wake: (session?: PaneSession) => Promise<string | undefined>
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
