import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Platform, View } from "react-native"
import { StatusBar } from "expo-status-bar"
import { AccountClient, AccountError } from "./src/account-client.ts"
import { AccountEntry } from "./src/account-entry.tsx"
import { Action, Note, WorkspaceLoading, accountStyles } from "./src/account-ui.tsx"
import { darkMedia, documentOf } from "./src/dom.ts"
import { guestScrollbarCss, tokensOf } from "./src/palette.ts"
import { shellOf, shellFetch } from "./src/shell.ts"
import { color, THEME_CSS } from "./src/theme"
import { uiStore } from "./src/ui-state.ts"
import { Workspace, type Place } from "./src/workspace.tsx"
import { EmbeddedScreen } from "./src/embedded-screen.tsx"
import { MiniBar } from "./src/mini-bar.tsx"
import { startMediaSessionMirror } from "./src/media-session-mirror.ts"
import { PresentationLifecycle, PresentationLifecycleContext, usePresentationUpdate } from "./src/presentation-context.tsx"

const locationURL = () => new URL(documentOf()?.location.href ?? "http://localhost/")
const ACCOUNT_ORIGIN = documentOf()?.querySelector('meta[name="berry-account"]')?.getAttribute("content") ?? undefined
const PAGES = ["account", "profile", "settings", "reset-password", "billing-return"] as const
/** The desktop app lives at one address; its pages are named in the query so no page ever leaves the app. */
const pageOf = (route: URL): string => {
  if (route.protocol === "berry:") return PAGES.find(page => route.searchParams.has(page)) ?? ""
  return route.pathname.replace(/^\//, "")
}

export default function App() {
  const presentation = useMemo(() => new PresentationLifecycle(), [])
  const updating = usePresentationUpdate(presentation)
  const [ui, setUi] = useState(() => uiStore.held())
  const [appearanceReady, setAppearanceReady] = useState(() => !shellOf()?.themePreference)
  const [route, setRoute] = useState(locationURL)
  const client = useMemo(() => {
    if (["http:", "https:"].includes(route.protocol)) return new AccountClient(route.origin)
    const shell = shellOf()
    // The desktop reaches its account through the shell's own session; the page never leaves berry://app.
    if (route.protocol === "berry:" && ACCOUNT_ORIGIN && shell?.accountRequest) return new AccountClient(ACCOUNT_ORIGIN, shellFetch(shell))
    return undefined
  }, [route.protocol, route.origin])
  const [place, setPlace] = useState<"chat" | "settings">("chat")
  const [accountName, setAccountName] = useState<string>()
  useEffect(() => {
    let live = true
    if (!client) { setAccountName(undefined); return }
    client.session().then(session => { if (live) setAccountName(session?.user ? session.user.name || session.user.email : undefined) }).catch(() => {})
    return () => { live = false }
  }, [client])
  const navigate = useCallback((path: string, replace = false) => {
    const document = documentOf()
    if (!document) return
    if (document.location.protocol === "berry:") {
      const target = new URL(path, "berry://app/")
      const url = new URL("berry://app/index.html")
      const page = target.pathname.replace(/^\//, "")
      if (page) url.searchParams.set(page, "")
      for (const [key, value] of target.searchParams) url.searchParams.set(key, value)
      url.hash = target.hash
      setRoute(url)
      return
    }
    const url = new URL(path, document.location.href)
    if (url.origin !== document.location.origin) throw new Error("Account navigation must stay on its origin")
    globalThis.history[replace ? "replaceState" : "pushState"](null, "", url.href)
    setRoute(url)
  }, [])
  // A sign-in ended from another client closes the machine's wire first: asked then, the person is at the sign-in page
  // at once instead of watching a workspace reconnect forever.
  // Asked once an outage and never faster than the account door allows: an account's code is answered at once, a bare
  // outage at most every 30 s, and nothing for a minute after the door said 429 (staging, 2026-09-23: a client asking
  // at every flicker of its wire drew 429s and was shown a sign-in error while signed in).
  const quietUntil = useRef(0)
  const standing = useCallback((code?: string) => {
    const now = Date.now()
    if (!client || now < quietUntil.current - (code ? 30_000 : 0)) return
    quietUntil.current = now + 30_000
    void client.recoveryRoute(code).then(path => { if (path) navigate(path, true) })
      .catch(error => { if (error instanceof AccountError && error.status === 429) quietUntil.current = Date.now() + 60_000 })
  }, [client, navigate])
  useEffect(() => {
    const changed = () => setRoute(locationURL())
    globalThis.addEventListener?.("popstate", changed)
    globalThis.addEventListener?.("hashchange", changed)
    return () => { globalThis.removeEventListener?.("popstate", changed); globalThis.removeEventListener?.("hashchange", changed) }
  }, [])
  useEffect(() => uiStore.save(ui), [ui])
  useEffect(() => {
    let cancelled = false
    const preference = shellOf()?.themePreference
    if (preference) void preference().then(theme => {
      if (!cancelled && ["system", "light", "dark"].includes(theme)) setUi(held => ({ ...held, theme }))
    }).catch(() => {}).finally(() => { if (!cancelled) setAppearanceReady(true) })
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    if (!appearanceReady) return
    const document = documentOf()
    if (ui.theme === "system") document?.documentElement.removeAttribute("data-theme")
    else document?.documentElement.setAttribute("data-theme", ui.theme)
    const media = darkMedia()
    const report = () => {
      const scheme = ui.theme === "system" ? media?.matches ? "dark" : "light" : ui.theme
      const palette = tokensOf(scheme)
      shellOf()?.theme?.({ scheme, background: palette.surface, ink: palette.inkSecondary, mode: ui.theme, guestCss: guestScrollbarCss() })
    }
    report()
    media?.addEventListener("change", report)
    return () => media?.removeEventListener("change", report)
  }, [ui.theme, appearanceReady])
  const page = pageOf(route)
  // The desktop's floating bar is this same app at its own address; the main page mirrors its session to the shell.
  const miniBar = route.protocol === "berry:" && route.searchParams.has("minibar")
  useEffect(() => miniBar ? undefined : startMediaSessionMirror(shellOf()), [miniBar])
  const account = page === "account" || page === "reset-password"
  const profile = page === "profile" && client !== undefined
  useEffect(() => { if (documentOf() && account) documentOf()!.title = "Welcome · Berry" }, [account])
  // The shell asks for the settings by address (the tray's Settings item); the address is read once into the place.
  useEffect(() => { if (page === "settings") { setPlace("settings"); navigate("/", true) } }, [page, navigate])
  const screen: Place = profile ? "account" : place
  const onPlace = useCallback((next: Place) => {
    if (next === "account") { navigate("/profile"); return }
    if (profile) navigate("/", true)
    setPlace(next)
  }, [navigate, profile])
  if (miniBar) return <MiniBar />
  return <PresentationLifecycleContext.Provider value={presentation}><View style={{ flex: 1, backgroundColor: color.ground }}>
    {Platform.OS === "web" && createElement("style", null, THEME_CSS)}
    <StatusBar style={ui.theme === "dark" ? "light" : ui.theme === "light" ? "dark" : "auto"} />
    {route.protocol === "berry:" && route.searchParams.has("startup") ? <WorkspaceLoading />
      : route.pathname === "/embed/screen" && /^[a-f0-9]{64}$/.test(route.searchParams.get("address") ?? "")
      ? <EmbeddedScreen route={route} />
      : client && account ? <AccountEntry client={client} route={route} navigate={navigate} />
      : page === "billing-return" ? <View style={[accountStyles.content, { justifyContent: "center", gap: 20 }]}>
        <Note>Your plan updates after Stripe confirms payment. Closing checkout does not activate a subscription.</Note>
        <Action label="Back to your plan" onPress={() => navigate("/profile#plan", true)} />
      </View> : <Workspace {...(client ? { customer: client } : {})} ui={ui} setUi={setUi} place={screen} onPlace={onPlace} onOffline={standing} {...(client && profile ? { profile: { client, route, navigate } } : {})} {...(accountName === undefined ? {} : { account: accountName })} />}
    {updating && <View style={{ position: "absolute", inset: 0, backgroundColor: color.ground }}><WorkspaceLoading /></View>}
  </View></PresentationLifecycleContext.Provider>
}
