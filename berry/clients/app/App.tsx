import { createElement, useCallback, useEffect, useMemo, useState } from "react"
import { Platform, View } from "react-native"
import { StatusBar } from "expo-status-bar"
import { AccountClient } from "./src/account-client.ts"
import { AccountEntry } from "./src/account-entry.tsx"
import { AccountProfile } from "./src/account-profile.tsx"
import { Action, Note, WorkspaceLoading, accountStyles } from "./src/account-ui.tsx"
import { darkMedia, documentOf } from "./src/dom.ts"
import { guestScrollbarCss, tokensOf } from "./src/palette.ts"
import { shellOf } from "./src/shell.ts"
import { color, THEME_CSS } from "./src/theme"
import { uiStore } from "./src/ui-state.ts"
import { Workspace } from "./src/workspace.tsx"
import { EmbeddedScreen } from "./src/embedded-screen.tsx"
import { PresentationLifecycle, PresentationLifecycleContext, usePresentationUpdate } from "./src/presentation-context.tsx"

const locationURL = () => new URL(documentOf()?.location.href ?? "http://localhost/")
export default function App() {
  const presentation = useMemo(() => new PresentationLifecycle(), [])
  const updating = usePresentationUpdate(presentation)
  const [ui, setUi] = useState(() => uiStore.held())
  const [appearanceReady, setAppearanceReady] = useState(() => !shellOf()?.themePreference)
  const [route, setRoute] = useState(locationURL)
  const client = useMemo(() => ["http:", "https:"].includes(route.protocol) ? new AccountClient(route.origin) : undefined, [route.origin])
  const navigate = useCallback((path: string, replace = false) => {
    const document = documentOf()
    if (document) {
      const url = new URL(path, document.location.href)
      if (url.origin !== document.location.origin) throw new Error("Account navigation must stay on its origin")
      globalThis.history[replace ? "replaceState" : "pushState"](null, "", url.href)
      setRoute(url)
    }
  }, [])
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
  const account = ["/account", "/reset-password"].includes(route.pathname)
  const profile = route.pathname === "/profile"
  useEffect(() => { if (documentOf() && (account || profile)) documentOf()!.title = `${profile ? "Profile" : "Welcome"} · Berry` }, [account, profile])
  return <PresentationLifecycleContext.Provider value={presentation}><View style={{ flex: 1, backgroundColor: color.ground }}>
    {Platform.OS === "web" && createElement("style", null, THEME_CSS)}
    <StatusBar style={ui.theme === "dark" ? "light" : ui.theme === "light" ? "dark" : "auto"} />
    {route.protocol === "berry:" && route.searchParams.has("startup") ? <WorkspaceLoading />
      : route.pathname === "/embed/screen" && /^[a-f0-9]{64}$/.test(route.searchParams.get("address") ?? "")
      ? <EmbeddedScreen route={route} />
      : client && account ? <AccountEntry client={client} route={route} navigate={navigate} />
      : client && profile ? <AccountProfile client={client} route={route} navigate={navigate} theme={ui.theme} onTheme={theme => setUi(held => ({ ...held, theme }))} />
      : route.pathname === "/billing-return" ? <View style={[accountStyles.content, { justifyContent: "center", gap: 20 }]}>
        <Note>Your plan updates after Stripe confirms payment. Closing checkout does not activate a subscription.</Note>
        <Action label="Back to your plan" onPress={() => navigate("/profile#plan", true)} />
      </View> : <Workspace ui={ui} setUi={setUi} onProfile={() => navigate("/profile")} />}
    {updating && <View style={{ position: "absolute", inset: 0, backgroundColor: color.ground }}><WorkspaceLoading /></View>}
  </View></PresentationLifecycleContext.Provider>
}
