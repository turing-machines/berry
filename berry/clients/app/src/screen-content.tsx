import { createElement, useEffect, useMemo, useRef, useState } from "react"
import { Text, View } from "react-native"
import { SCREEN_SANDBOX, type WireScreen } from "../../../server/wire.ts"
import { errorMessage } from "../../../utils/errors.cjs"
import { Api } from "./api.ts"
import { darkMedia, documentOf } from "./dom.ts"
import { hostTokens } from "./palette.ts"
import { ScreenSession } from "./screen-session.ts"
import { color, themedStyles } from "./theme"

const ScreenFrame = ({ uri, screen, session, onError }: Readonly<{ uri: string; screen: WireScreen; session: ScreenSession; onError(error: string): void }>) => {
  const frame = useRef<HTMLIFrameElement>(null)
  const appearance = (): void => {
    const pinned = documentOf()?.documentElement.getAttribute("data-theme")
    const theme = pinned === "light" || pinned === "dark" ? pinned : darkMedia()?.matches === true ? "dark" : "light"
    frame.current?.contentWindow?.postMessage({ host: { theme, tokens: hostTokens(theme) } }, "*")
  }
  useEffect(() => {
    const receive = (event: MessageEvent): void => {
      if (event.source !== frame.current?.contentWindow || (screen.kind !== "page" && screen.kind !== "site")) return
      void session.report(event.data).catch(error => { if (!session.signal.aborted) onError(errorMessage(error)) })
    }
    window.addEventListener("message", receive)
    const root = documentOf()?.documentElement
    const observer = new MutationObserver(appearance)
    if (root !== undefined) observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] })
    const media = darkMedia()
    media?.addEventListener("change", appearance)
    return () => { window.removeEventListener("message", receive); observer.disconnect(); media?.removeEventListener("change", appearance) }
  }, [screen, session, onError])
  if (screen.kind === "app" && new URL(uri).origin === window.location.origin) return <Text style={styles.error}>An application must have its own origin.</Text>
  return createElement("iframe", { ref: frame, src: uri, title: screen.title, sandbox: screen.kind === "app" ? `${SCREEN_SANDBOX} allow-same-origin` : SCREEN_SANDBOX, onLoad: appearance, referrerPolicy: "no-referrer", style: { width: "100%", height: "100%", border: 0, background: color.surface } })
}

/** Executable content only. Viewer chrome and actions belong to the attachment viewer. */
export const ScreenContent = ({ server, address }: Readonly<{ server: string; address: string }>) => {
  const api = useMemo(() => new Api(server), [server])
  const [held, setHeld] = useState<Readonly<{ screen: WireScreen; session: ScreenSession }>>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    const session = new ScreenSession(api, address)
    setHeld(undefined)
    setError(undefined)
    void api.screen(address, AbortSignal.any([session.signal, AbortSignal.timeout(30_000)])).then(screen => {
      if (session.signal.aborted) return
      if (screen.kind !== "page" && screen.kind !== "site" && screen.kind !== "app") throw new Error("This is not a web page")
      if (screen.kind === "app" && new URL(screen.url).origin === new URL(server).origin) throw new Error("This screen cannot open because its security configuration is invalid.")
      setHeld({ screen, session })
    }).catch(error => { if (!session.signal.aborted) setError(errorMessage(error)) })
    return () => session.dispose()
  }, [address, api, server])
  return <View style={styles.pane}>
    {error !== undefined && <Text selectable style={styles.error}>{error}</Text>}
    {held === undefined && error === undefined && <Text style={styles.note}>Opening page…</Text>}
    {held !== undefined && <ScreenFrame uri={held.screen.kind === "app" ? held.screen.url : api.screenSite(address)} screen={held.screen} session={held.session} onError={setError} />}
  </View>
}

const styles = themedStyles(() => ({
  pane: { flex: 1, minHeight: 0, alignSelf: "stretch", backgroundColor: color.surface },
  note: { color: color.inkMuted, padding: 18 },
  error: { color: color.danger, padding: 12 },
}))
