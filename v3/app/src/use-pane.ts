import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Platform, useWindowDimensions } from "react-native"

import type { HeadPage } from "./api"
import { faceOf, type AttachmentRef } from "./feed"

/**
 * THE PANE'S STATE MACHINE — who decides what stands beside the chat, and
 * when. Small, and every law in it was bought by a live session:
 *
 * - A screen takes the pane ONCE, when it ARRIVES (an event, never a
 *   state assertion): asserted as state, every render re-imposed the
 *   newest screen and an older chip could not hold the pane it was
 *   pressed for.
 * - After that the pane belongs to the user: the chip is a toggle — its
 *   own screen closes, any other opens.
 * - A relayout (the pane opening or closing) is marked so the feed's
 *   tail-follow does not animate through it: the chat column resizing
 *   read as a scroll jump.
 * - Off wide glass there is no pane: a screen opens in the full-screen
 *   viewer instead.
 */
export const usePane = (page: HeadPage | undefined) => {
  const [pane, setPane] = useState<AttachmentRef>()
  const [viewer, setViewer] = useState<AttachmentRef>()
  /** The newest screen this surface has already reacted to. */
  const greeted = useRef<string | undefined>(undefined)
  /** Set while a relayout is in flight; the feed reads and clears it. */
  const relayout = useRef(false)
  const wide = useWindowDimensions().width >= 1000 && Platform.OS === "web"

  const openScreen = useCallback(
    (item: AttachmentRef) => {
      if (wide) {
        relayout.current = true
        setPane(item)
      } else setViewer(item)
    },
    [wide],
  )

  const closePane = useCallback(() => {
    relayout.current = true
    setPane(undefined)
  }, [])

  /** The chip is a toggle: the same gesture, both directions. */
  const toggleScreen = useCallback(
    (item: AttachmentRef) => {
      if (pane?.block === item.block) closePane()
      else openScreen(item)
    },
    [closePane, openScreen, pane],
  )

  // The screen this Head wears: its pin, else the newest it holds —
  // derived from the page itself, independent of what the feed displays.
  const face = useMemo(() => (page === undefined ? undefined : faceOf(page)), [page])

  useEffect(() => {
    if (face === undefined || greeted.current === face.block) return
    // Marking it greeted BEFORE anything else keeps every later render —
    // a close, an older chip pressed, a resize — the user's to decide.
    greeted.current = face.block
    if (!wide) return
    relayout.current = pane === undefined
    setPane(face)
  }, [face, pane, wide])

  return { pane, viewer, setViewer, wide, relayout, openScreen, closePane, toggleScreen }
}
