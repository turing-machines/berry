import { useEffect, useRef, type ReactElement } from "react"
import { Platform } from "react-native"
// @ts-expect-error react-native-web ships no TypeScript types for the interop hook.
import { unstable_createElement } from "react-native-web"

import { readPageEvent, readPageFault } from "./page-event.ts"

/**
 * Web-only DOM interop: the browser's own media elements are the players.
 * Every component here renders null off web — native surfaces fall back to
 * the plain file card.
 */
const dom = (type: string, props: object): ReactElement | null =>
  Platform.OS === "web" ? (unstable_createElement(type, props) as ReactElement) : null

export const DomVideo = (props: {
  src: string
  controls?: boolean
  autoPlay?: boolean
  muted?: boolean
  preload?: string
  style?: object
}): ReactElement | null => dom("video", props)

export const DomAudio = (props: { src: string; controls?: boolean; style?: object }): ReactElement | null =>
  dom("audio", props)

export const DomFrame = (props: { src: string; title: string; style?: object }): ReactElement | null =>
  dom("iframe", props)

/**
 * A live screen: a sandboxed frame over a served text/html blob. Scripts
 * run, same-origin does not — the page computes and paints but never
 * touches the host. Its one way back is `parent.postMessage({event}, "*")`,
 * heard here with the source window checked so only this frame speaks as
 * this screen. Relative URLs (e.g. /blobs/<id>) resolve against the
 * serving origin because the frame loads by src, not srcdoc.
 */
export const DomScreen = ({
  src,
  title,
  onEvent,
  onFault,
  style,
}: {
  src: string
  title: string
  onEvent?: (event: unknown) => void
  onFault?: (fault: unknown) => void
  style?: object
}): ReactElement | null => {
  const frame = useRef<HTMLIFrameElement | null>(null)
  useEffect(() => {
    if (Platform.OS !== "web") return
    const hear = (e: MessageEvent): void => {
      if (frame.current === null || e.source !== frame.current.contentWindow) return
      const act = readPageEvent(e.data)
      if (act !== undefined) return void onEvent?.(act)
      const failed = readPageFault(e.data)
      if (failed !== undefined) onFault?.(failed)
    }
    window.addEventListener("message", hear)
    return () => window.removeEventListener("message", hear)
  }, [onEvent, onFault])
  // WHAT AN APPLICATION NEEDS FROM ITS HOST. The page told us itself: a
  // first-person maze called requestPointerLock and the browser refused it
  // because the frame was sandboxed without the permission — a 3D game
  // cannot be played without the mouse, and a report was the only reason
  // anyone learned of it. Same-origin stays refused: the page still cannot
  // touch this host.
  return dom("iframe", {
    ref: frame,
    src,
    title,
    sandbox: "allow-scripts allow-pointer-lock",
    allow: "fullscreen; autoplay; gamepad; xr-spatial-tracking",
    style,
  })
}

export const isWeb = Platform.OS === "web"
