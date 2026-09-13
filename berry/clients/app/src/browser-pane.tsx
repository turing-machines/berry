import { createElement, useEffect, useMemo, useRef, useState } from "react"
import { Platform, Pressable, Text, TextInput, View } from "react-native"
import type { WireBrowser } from "../../../server/wire.ts"
import { errorMessage } from "../../../utils/errors.cjs"
import { Api } from "./api.ts"
import { CastPane } from "./cast-pane"
import { clientEnvironment } from "./client-environment"
import { useActive } from "./use-active.ts"
import { CoalescedStore } from "./coalesced-store.ts"
import { shellOf } from "./shell.ts"
import { color, themedStyles } from "./theme"

const identity = new CoalescedStore<string>("berry.browser.client", value => value ?? clientEnvironment.identity(), value => value)
const client = (): string => {
  const value = identity.held()
  identity.save(value)
  return value
}

type Guest = HTMLElement & { getWebContentsId(): number; goBack(): void; goForward(): void; reload(): void; loadURL(url: string): Promise<void> }

const BrowserGuest = ({ browser, api }: Readonly<{ browser: WireBrowser; api: Api }>) => {
  const guest = useRef<Guest>(null)
  const [url, setUrl] = useState(browser.url)
  const [error, setError] = useState<string>()
  const shell = shellOf()
  useEffect(() => {
    const element = guest.current
    if (element === null || shell?.paneHost === undefined) return
    let disposed = false
    let bound = false
    const name = client()
    const wire = api.browserWire(browser.host, name)
    const ready = (): void => {
      if (bound) return
      bound = true
      void shell.paneHost!(element.getWebContentsId(), wire).then(result => {
        if (!disposed && !result.ok) setError(result.error ?? "Browser connection refused")
      }).catch(error => { if (!disposed) setError(errorMessage(error)) })
    }
    const failure = (event: Event): void => {
      const failed = event as Event & { errorCode: number; errorDescription: string }
      if (failed.errorCode !== -3) setError(failed.errorDescription)
    }
    const navigated = (event: Event): void => {
      const next = event as Event & { url?: string }
      if (next.url !== undefined) setUrl(next.url)
    }
    element.addEventListener("dom-ready", ready)
    element.addEventListener("did-fail-load", failure)
    element.addEventListener("did-navigate", navigated)
    return () => {
      disposed = true
      element.removeEventListener("dom-ready", ready)
      element.removeEventListener("did-fail-load", failure)
      element.removeEventListener("did-navigate", navigated)
      void shell.paneRelease?.(wire)
    }
  }, [api, browser.host, shell])
  return <View style={styles.guest}>
    <View style={styles.toolbar}>
      <Pressable accessibilityLabel="Browser back" onPress={() => guest.current?.goBack()}><Text style={styles.action}>←</Text></Pressable>
      <Pressable accessibilityLabel="Browser forward" onPress={() => guest.current?.goForward()}><Text style={styles.action}>→</Text></Pressable>
      <Pressable onPress={() => { setError(undefined); guest.current?.reload() }}><Text style={styles.action}>Reload</Text></Pressable>
      <TextInput accessibilityLabel="Browser address" style={styles.url} value={url} onChangeText={setUrl} onSubmitEditing={() => {
        if (!/^https?:\/\//.test(url)) { setError("Enter an HTTP(S) URL"); return }
        void guest.current?.loadURL(url).catch(error => setError(errorMessage(error)))
      }} />
    </View>
    {error !== undefined && <Text style={styles.error}>{error}</Text>}
    {Platform.OS === "web" && shell?.paneHost !== undefined
      ? createElement("webview", { ref: guest, src: browser.url, partition: "persist:attach", style: { flex: 1, width: "100%", height: "100%" } })
      : <Text style={styles.note}>This browser is hosted by Berry Desktop. Open Desktop to connect it.</Text>}
  </View>
}

export const BrowserPane = ({ server }: Readonly<{ server: string }>) => {
  const active = useActive()
  const api = useMemo(() => new Api(server), [server])
  const [browsers, setBrowsers] = useState<readonly WireBrowser[]>([])
  const [selected, setSelected] = useState<string>()
  const [url, setUrl] = useState("https://example.com")
  const [error, setError] = useState<string>()
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const refresh = async (): Promise<void> => {
      try {
        const next = await api.browsers(AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]))
        if (disposed) return
        setBrowsers(next)
        setSelected(previous => next.some(browser => browser.id === previous) ? previous : next.at(-1)?.id)
        setError(undefined)
      } catch (error) { if (!disposed) setError(errorMessage(error)) }
      if (!disposed) timer = setTimeout(() => void refresh(), 2000)
    }
    void refresh()
    return () => { disposed = true; controller.abort(); clearTimeout(timer) }
  }, [api, revision, active])
  const act = (action: "open" | "close", args: unknown): void => {
    void api.browserAction(action, args).then(() => setRevision(value => value + 1)).catch(error => setError(errorMessage(error)))
  }
  return <View style={styles.pane}>
    <View style={styles.toolbar}>
      <TextInput accessibilityLabel="New browser URL" style={styles.url} value={url} onChangeText={setUrl} />
      <Pressable onPress={() => act("open", { id: clientEnvironment.identity(), url })}><Text style={styles.action}>Open browser</Text></Pressable>
    </View>
    <View style={styles.tabs}>{browsers.map(browser => <View key={browser.id} style={styles.tab}>
      <Pressable onPress={() => setSelected(browser.id)}><Text style={[styles.label, selected === browser.id && styles.active]}>{browser.title}{browser.driving ? " · driving" : ""}</Text></Pressable>
      <Pressable accessibilityLabel={`Close ${browser.title}`} onPress={() => act("close", { id: browser.id })}><Text style={styles.action}>×</Text></Pressable>
    </View>)}</View>
    {error !== undefined && <Text style={styles.error}>{error}</Text>}
    {browsers.length === 0 && <Text style={styles.note}>Open a browser here or ask Berry to open one.</Text>}
    <View style={styles.pages}>
      {browsers.map(browser => <View key={browser.id} pointerEvents={browser.id === selected ? "auto" : "none"} style={[styles.page, browser.id !== selected && styles.hidden]}>
        {browser.error ? <Text style={styles.error}>{browser.error}</Text> : browser.view
          ? browser.id === selected && <CastPane server={server} token={browser.view} />
          : <BrowserGuest browser={browser} api={api} />}
      </View>)}
    </View>
  </View>
}

const styles = themedStyles(() => ({
  pane: { flex: 1, minHeight: 0, backgroundColor: color.surface },
  guest: { flex: 1, minHeight: 0 },
  pages: { flex: 1, minHeight: 0, overflow: "hidden" },
  page: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  // Inactive guests still need a viewport for lazy loading and CDP capture.
  hidden: { opacity: 0 },
  toolbar: { flexDirection: "row", gap: 10, padding: 8, alignItems: "center", borderBottomWidth: 1, borderBottomColor: color.border },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 8 },
  tab: { flexDirection: "row", gap: 10, alignItems: "center" },
  url: { flex: 1, minWidth: 0, color: color.ink, fontSize: 12, padding: 6, backgroundColor: color.fill, borderRadius: 6 },
  label: { color: color.inkSecondary, fontSize: 12 },
  active: { color: color.accent },
  action: { color: color.accent, fontSize: 12 },
  error: { color: color.danger, padding: 10 },
  note: { color: color.inkMuted, padding: 16 },
}))
