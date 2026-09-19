import { useCallback, useEffect, useMemo, useState } from "react"
import { AppState, BackHandler, KeyboardAvoidingView, Platform, useColorScheme } from "react-native"
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context"
import * as SecureStore from "expo-secure-store"
import * as Linking from "expo-linking"
import { StatusBar } from "expo-status-bar"
import { AccountClient } from "./src/account-client.ts"
import { AccountEntry } from "./src/account-entry.tsx"
import { WorkspaceLoading } from "./src/account-ui.tsx"
import { clientEnvironment, cloudOrigin, appScheme, clouds, chooseCloud } from "./src/client-environment.native.ts"
import { ConnectionGear, ConnectionScreen } from "./src/connection-screen.native.tsx"
import { applyAppearance, color } from "./src/theme.native.ts"
import { DEFAULT_UI_STATE, type UiState } from "./src/ui-state.ts"
import { Workspace, type Place } from "./src/workspace.tsx"

export default function App() {
  const [route, setRoute] = useState(() => new URL("/account", cloudOrigin))
  const [ui, setUi] = useState<UiState>(DEFAULT_UI_STATE)
  const [ready, setReady] = useState(false)
  const [place, setPlace] = useState<"chat" | "settings">("chat")
  const [connection, setConnection] = useState(false)
  const system = useColorScheme() === "dark" ? "dark" : "light"
  applyAppearance(ui.theme, system)
  const client = useMemo(() => new AccountClient(cloudOrigin, clientEnvironment.request, provider => clientEnvironment.socialSignIn(provider)), [])
  const navigate = useCallback((path: string) => {
    const url = new URL(path, cloudOrigin)
    if (url.origin !== cloudOrigin) throw new Error("Account navigation must stay on its origin")
    setRoute(url)
  }, [])
  useEffect(() => {
    let alive = true
    void SecureStore.getItemAsync(`${appScheme}.theme`).then(theme => {
      if (alive && ["system", "dark", "light"].includes(theme ?? "")) setUi(held => ({ ...held, theme: theme as UiState["theme"] }))
    }).catch(() => {}).finally(() => { if (alive) setReady(true) })
    return () => { alive = false }
  }, [])
  useEffect(() => { if (ready) void SecureStore.setItemAsync(`${appScheme}.theme`, ui.theme).catch(() => {}) }, [ready, ui.theme])
  useEffect(() => {
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active" && route.pathname !== "/account") void client.session().then(session => { if (!session) navigate("/account") }).catch(() => {})
    })
    return () => subscription.remove()
  }, [client, navigate, route.pathname])
  useEffect(() => {
    const receive = ({ url }: { url: string }) => {
      const incoming = new URL(url)
      if (incoming.protocol !== `${appScheme}:`) return
      const path = `/${incoming.hostname}${incoming.pathname}`.replace(/\/$/, "")
      // The vendor auth client owns /account callbacks until it persists the session.
      if (["/reset-password", "/billing-return"].includes(path)) navigate((path === "/billing-return" ? "/profile#plan" : path + incoming.search))
    }
    const listener = Linking.addEventListener("url", receive)
    void Linking.getInitialURL().then(url => { if (url) receive({ url }) })
    return () => listener.remove()
  }, [navigate])
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (connection) { setConnection(false); return true }
      if (ui.dock.open) { setUi(held => ({ ...held, dock: { ...held.dock, open: false } })); return true }
      if (route.pathname === "/profile") { navigate("/"); return true }
      if (place === "settings") { setPlace("chat"); return true }
      return false
    })
    return () => back.remove()
  }, [connection, ui.dock.open, route.pathname, place, navigate])
  const account = route.pathname === "/account" || route.pathname === "/reset-password"
  const profile = route.pathname === "/profile"
  const screen: Place = profile ? "account" : place
  const onPlace = useCallback((next: Place) => {
    if (next === "account") { navigate("/profile"); return }
    if (profile) navigate("/")
    setPlace(next)
  }, [navigate, profile])
  return <SafeAreaProvider><SafeAreaView style={{ flex: 1, backgroundColor: color.ground }}>
    <StatusBar style={(ui.theme === "system" ? system : ui.theme) === "dark" ? "light" : "dark"} />
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      {!ready ? <WorkspaceLoading /> : account && connection ? <ConnectionScreen clouds={clouds} current={cloudOrigin} choose={chooseCloud} onDone={() => setConnection(false)} />
        : account ? <><AccountEntry client={client} route={route} navigate={navigate} />{clouds.length > 1 && <ConnectionGear onPress={() => setConnection(true)} />}</>
        : <Workspace ui={ui} setUi={setUi} endpoint={cloudOrigin} place={screen} onPlace={onPlace} {...(profile ? { profile: { client, route, navigate } } : {})} />}
    </KeyboardAvoidingView>
  </SafeAreaView></SafeAreaProvider>
}
