import { createElement, useEffect, useState } from "react"
import { Platform, View } from "react-native"
import { MediaSessionRow, useElapsedSeconds } from "./media-session-row.tsx"
import type { MediaSessionMirror } from "./media-session-store.ts"
import { shellOf } from "./shell.ts"
import { color, THEME_CSS, themedStyles } from "./theme"

/** The bar's body drags its window, as the app's title bar does; its buttons do not. Nothing outside the pill is
 * painted: the page and the window behind it are transparent, so the pill is the window's whole shape. */
const MINI_BAR_CSS = [
  `html,body,#root{background:transparent!important;overflow:hidden}`,
  `#berry-minibar{-webkit-app-region:drag;app-region:drag;user-select:none;-webkit-user-select:none}`,
  `#berry-minibar [role="button"]{-webkit-app-region:no-drag;app-region:no-drag}`,
].join("\n")
/** Room around the pill for its shadow: part of the window the pointer passes through. */
const MARGIN = 14

/** The desktop's floating bar: the session's row as a window of its own while Berry's window is out of sight. The
 * session lives in the main page; this page shows what the shell relays and sends its buttons back the same road. */
export function MiniBar() {
  const shell = shellOf()
  const [mirror, setMirror] = useState<MediaSessionMirror | null>(null)
  useEffect(() => {
    const stop = shell?.onMediaSession?.(setMirror)
    shell?.miniBarReady?.()
    return stop
  }, [shell])
  const seconds = useElapsedSeconds(mirror?.began)
  if (mirror === null) return null
  return <View style={styles.page}>
    {Platform.OS === "web" && createElement("style", null, `${THEME_CSS}\n${MINI_BAR_CSS}`)}
    <View style={styles.frame} onLayout={event => shell?.miniBarSize?.({ width: Math.ceil(event.nativeEvent.layout.width), height: Math.ceil(event.nativeEvent.layout.height) })}>
      <View id="berry-minibar" style={styles.pill} onPointerEnter={() => shell?.miniBarHover?.(true)} onPointerLeave={() => shell?.miniBarHover?.(false)}>
        <MediaSessionRow face={mirror} phase={mirror.phase} muted={mirror.muted} seconds={seconds}
          onMute={muted => shell?.mediaControl?.(muted ? "mute" : "unmute")} onStop={() => shell?.mediaControl?.("stop")} onOpen={() => shell?.mediaControl?.("open")} />
      </View>
    </View>
  </View>
}

const styles = themedStyles(() => ({
  page: { alignItems: "flex-start" },
  frame: { padding: MARGIN, alignSelf: "flex-start" },
  pill: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 6, borderRadius: 26, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, boxShadow: "0 6px 20px rgba(0, 0, 0, 0.28)" },
}))
