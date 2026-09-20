import { useEffect, useMemo, useState } from "react"
import { Text, View } from "react-native"
import { Api } from "./api.ts"
import { AttachmentActions, MediaPane } from "./attachments"
import type { MediaEntry } from "./presentation-types.ts"
import type { WireScreen } from "../../../server/wire.ts"
import { color, themedStyles } from "./theme"

/** A published descriptor resolves to the same viewer content and controls as a chat attachment. */
export const ScreenPane = ({ server, address }: Readonly<{ server: string; address: string }>) => {
  const api = useMemo(() => new Api(server), [server])
  const [screen, setScreen] = useState<WireScreen>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    setScreen(undefined); setError(undefined)
    void api.screen(address, AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])).then(screen => {
      if (controller.signal.aborted) return
      setScreen(screen)
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not open this file") })
    return () => controller.abort()
  }, [api, address])
  const interactive = screen?.kind === "page" || screen?.kind === "site" || screen?.kind === "app"
  const entry: MediaEntry | undefined = screen === undefined ? undefined : { address: screen.kind === "app" ? address : screen.content, name: screen.title,
    mediaType: screen.kind === "app" ? "text/html" : screen.mediaType, uri: api.screenData(address), ...(interactive ? { screen: address } : {}) }
  return <View style={styles.pane}>
    {entry ? <>
      <View style={styles.toolbar}><Text style={styles.title} numberOfLines={1}>{entry.name}</Text><AttachmentActions entry={entry} downloadable={screen?.kind !== "app"} /></View>
      <MediaPane entry={entry} />
    </> : <Text style={styles.note}>{error ?? "Opening…"}</Text>}
  </View>
}
const styles = themedStyles(() => ({
  pane: { flex: 1, minHeight: 0 },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 16, padding: 12, borderBottomWidth: 1, borderBottomColor: color.border },
  title: { flex: 1, color: color.ink, fontSize: 13, fontWeight: "600" },
  note: { color: color.inkMuted, padding: 18 },
}))
