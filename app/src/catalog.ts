import { Dimensions } from 'react-native'

import { CATALOG } from './surface'

/**
 * The display's announcement: what it is, what it renders, how big it is.
 * Sent to the port on attach and when the viewport crosses a bucket; the
 * port publishes it verbatim as the `displays` system entry (screen.md §4).
 * Geometry is bucketed so window-dragging never spams the permanent tape.
 */
export function catalogText(): string {
  const { width, height } = Dimensions.get('window')
  const bucket = (v: number) => Math.max(200, Math.round(v / 200) * 200)
  const components = Object.entries(CATALOG)
    .map(([name, sig]) => (sig ? `${name} (${sig})` : name))
    .join(', ')
  return `DISPLAYS
web — attached, viewport ≈${bucket(width)}×${bucket(height)} css px. A
{"surface"} spec renders as a card IN THE CHAT at its message's place —
the default, no field needed; components: ${components}. A spec carrying
"placement": "screen" INSIDE the surface object takes the screen pane
beside the chat instead — for dashboards and big artifacts. A spec may
ride with prose: one fenced {"surface"} per message renders, and the words
around it stay as its caption. Events from a card carry "at" (the card's
block hash) beside "action" and "screen"; any card in the scrollback stays
live. The pane also shows:
- a full HTML page (sandboxed iframe; scripts and CDN loading work; the
  page reports events with parent.postMessage({action: {...}}, "*")) —
  always the pane, never the chat, and it must be the ENTIRE message
  (one fence tolerated); prose around a page is a quotation and stays text
- a data block pinned with ref("screen"): text/html shows as a page,
  image/* as an image — put a file, pin its block, it is on screen
- a pin ALWAYS shows its target — prose shows as plain text, so pin the
  page itself, never a message about it.
Binding: a spec may carry "data" beside "components", and any component
property may be {"path": "/a/b"} into it. A later message {"surface":
{"at": "<block hash>", "data": {...}}} without components is a merge patch
(null deletes) feeding that surface — no "at" feeds the current screen —
and the display re-renders in place. Inputs write into the data at their
"path" (default /<component id>); every event carries "data" — the user's
changes — beside action, screen and at. A full spec WITH "at" replaces that
surface in place — components and all.
Data blocks on the tape are served to pages at /blob/<block-hash>.`
}
