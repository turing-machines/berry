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
 * A live screen: a frame over a served text/html blob, running with the
 * machine's REAL origin — storage persists, modules report their own
 * errors, nothing throws at code a model writes by prior. The cage that
 * stood here (sandbox, opaque origin) taught nothing but detours on live
 * tapes; the boundary that remains is the browser's own cross-origin
 * isolation — this surface lives on another origin, so the page still
 * cannot touch the host. Its one way back is
 * `parent.postMessage({event}, "*")`, heard here with the source window
 * checked so only this frame speaks as this screen. Relative URLs
 * (e.g. /blobs/<id>) resolve against the serving origin because the frame
 * loads by src, not srcdoc.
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
  return dom("iframe", {
    ref: frame,
    src,
    title,
    allow: "fullscreen; autoplay; gamepad; xr-spatial-tracking",
    style,
  })
}

export const isWeb = Platform.OS === "web"
