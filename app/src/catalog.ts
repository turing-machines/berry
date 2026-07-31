import { Dimensions } from 'react-native'

import { CATALOG } from './surface'

/**
 * The display's announcement: what it is, what it renders, how big it is.
 * Sent to the port on attach and when the viewport crosses a bucket; the
 * port publishes it verbatim as the `displays` prompt entry (screen.md §4).
 * Geometry is bucketed so window-dragging never spams the permanent tape.
 */
export function catalogText(): string {
  const { width, height } = Dimensions.get('window')
  const bucket = (v: number) => Math.max(200, Math.round(v / 200) * 200)
  const components = Object.entries(CATALOG)
    .map(([name, sig]) => (sig ? `${name} (${sig})` : name))
    .join(', ')
  return `DISPLAYS
web — attached, viewport ≈${bucket(width)}×${bucket(height)} css px. It renders,
newest first, straight from your messages:
- a full HTML page (sandboxed iframe; scripts and CDN loading work; the
  page reports events with parent.postMessage({action: {...}}, "*"))
- a {"surface"} spec with components: ${components}
- a data block pinned with ref("screen"): text/html shows as a page,
  image/* as an image — put a file, pin its block, it is on screen
- a pin ALWAYS shows its target — prose shows as plain text, so pin the
  page itself, never a message about it
- plain prose stays in the chat.
Data blocks on the tape are served to pages at /blob/<block-hash>.`
}
