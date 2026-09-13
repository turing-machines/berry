import { createElement, useEffect, useMemo, useRef, useState } from "react"
import { Linking, Platform, Pressable, ScrollView, Text, View } from "react-native"
import { SCREEN_SANDBOX, type WireScreen } from "../../../server/wire.ts"
import { errorMessage } from "../../../utils/errors.cjs"
import { Api } from "./api.ts"
import { MediaPane } from "./attachments.tsx"
import { darkMedia, documentOf } from "./dom.ts"
import { tokensOf } from "./palette.ts"
import { renderMarkdown } from "./prose.ts"
import { ScreenSession } from "./screen-session.ts"
import { color, font, themedStyles } from "./theme"

const ScreenFrame = ({ uri, screen, session, onError }: Readonly<{ uri: string; screen: WireScreen; session: ScreenSession; onError(error: string): void }>) => {
  const frame = useRef<HTMLIFrameElement>(null)
  const appearance = (): void => {
    const pinned = documentOf()?.documentElement.getAttribute("data-theme")
    const theme = pinned === "light" || pinned === "dark" ? pinned : darkMedia()?.matches === true ? "dark" : "light"
    const palette = tokensOf(theme)
    frame.current?.contentWindow?.postMessage({ host: { theme, tokens: { background: palette.surface, ink: palette.ink, panel: palette.panel, border: palette.border, accent: palette.accent, "ink-muted": palette.inkMuted } } }, "*")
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

export const ScreenPane = ({ server, address }: Readonly<{ server: string; address: string }>) => {
  const api = useMemo(() => new Api(server), [server])
  const [screen, setScreen] = useState<WireScreen>()
  const [session, setSession] = useState<ScreenSession>()
  const [error, setError] = useState<string>()
  const [source, setSource] = useState<string>()
  const [raw, setRaw] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const held = new ScreenSession(api, address)
    setSession(held)
    setScreen(undefined)
    setSource(undefined)
    setError(undefined)
    setRaw(false)
    void api.screen(address, AbortSignal.any([held.signal, AbortSignal.timeout(30_000)])).then(async screen => {
      if (held.signal.aborted) return
      if (screen.kind === "app" && new URL(screen.url).origin === new URL(server).origin) throw new Error("An application must have a separate origin from the machine API")
      setScreen(screen)
      if (screen.kind === "text" || screen.kind === "page") {
        const response = await fetch(api.screenData(address), { signal: AbortSignal.any([held.signal, AbortSignal.timeout(30_000)]) })
        if (!response.ok) throw new Error(`Source request failed: ${response.status}`)
        const text = await response.text()
        if (!held.signal.aborted) setSource(text)
      }
    }).catch(error => { if (!held.signal.aborted) setError(errorMessage(error)) })
    return () => held.dispose()
  }, [address, api, revision])
  const uri = screen?.kind === "app" ? screen.url : screen?.kind === "site" ? api.screenSite(address) : api.screenData(address, screen?.kind === "page")
  return <View style={styles.pane}>
    <View style={styles.toolbar}>
      <Text style={styles.title} numberOfLines={1}>{screen?.title ?? "Screen"}</Text>
      {source !== undefined && <Pressable onPress={() => setRaw(!raw)}><Text style={styles.action}>{raw ? "Preview" : "Source"}</Text></Pressable>}
      <Pressable accessibilityLabel="Reload screen" onPress={() => setRevision(revision + 1)}><Text style={styles.action}>Reload</Text></Pressable>
      {screen !== undefined && <Pressable onPress={() => void Linking.openURL(uri)}><Text style={styles.action}>Open externally</Text></Pressable>}
    </View>
    {error !== undefined && <Text selectable style={styles.error}>{error}</Text>}
    {screen === undefined && error === undefined && <Text style={styles.note}>Loading screen…</Text>}
    {screen !== undefined && session !== undefined && (raw || screen.kind === "text" ? <ScrollView contentContainerStyle={styles.document}>
      {!raw && screen.kind === "text" && screen.mediaType === "text/markdown" && Platform.OS === "web"
        ? createElement("div", { className: "doc", dangerouslySetInnerHTML: { __html: renderMarkdown(source ?? "") } })
        : <Text selectable style={styles.source}>{source ?? "Loading source…"}</Text>}
    </ScrollView> : screen.kind === "page" || screen.kind === "site" || screen.kind === "app" ? Platform.OS === "web"
      ? <ScreenFrame key={revision} uri={uri} screen={screen} session={session} onError={setError} />
      : <Text style={styles.note}>Interactive screens open in Web or Desktop. Use Open externally on this device.</Text>
      : screen.kind === "media" ? screen.mediaType === "application/pdf" && Platform.OS === "web"
        ? createElement("iframe", { title: screen.title, src: uri, sandbox: SCREEN_SANDBOX, style: { width: "100%", height: "100%", border: 0 } })
        : <MediaPane entry={{ address: screen.content, mediaType: screen.mediaType, uri }} />
        : <Text style={styles.note}>This file is available through Open externally.</Text>)}
  </View>
}

const styles = themedStyles(() => ({
  pane: { flex: 1, minHeight: 0, alignSelf: "stretch", backgroundColor: color.surface },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 12, padding: 10, borderBottomWidth: 1, borderBottomColor: color.border },
  title: { flex: 1, color: color.ink, fontSize: 12, fontWeight: "600" },
  action: { color: color.accent, fontSize: 11 },
  document: { padding: 18 },
  source: { color: color.ink, fontFamily: font.mono, fontSize: 12, lineHeight: 18 },
  note: { color: color.inkMuted, padding: 18 },
  error: { color: color.danger, padding: 12 },
}))
