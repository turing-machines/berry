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
import { PushRegistration } from "./src/push.ts"
import { pushSource } from "./src/push-source.native.ts"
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
  // The Cloud reaches this phone while its app is not running exactly while the person is signed in with notices on.
  const push = useMemo(() => new PushRegistration(pushSource, { register: (token, platform) => client.registerPush(token, platform), unregister: () => client.unregisterPush() }, line => console.log(line)), [client])
  useEffect(() => () => push.close(), [push])
  const navigate = useCallback((path: string) => {
    const url = new URL(path, cloudOrigin)
    if (url.origin !== cloudOrigin) throw new Error("Account navigation must stay on its origin")
    setRoute(url)
  }, [])
  useEffect(() => {
    let alive = true
    // The notices switch is kept beside the theme: forgotten at every start, a person who switched notices off was
    // registered for push again the next time the app opened.
    void Promise.all([SecureStore.getItemAsync(`${appScheme}.theme`), SecureStore.getItemAsync(`${appScheme}.notify`)]).then(([theme, notify]) => {
      if (alive) setUi(held => ({ ...held, ...(["system", "dark", "light"].includes(theme ?? "") ? { theme: theme as UiState["theme"] } : {}), notify: notify !== "off" }))
    }).catch(() => {}).finally(() => { if (alive) setReady(true) })
    return () => { alive = false }
  }, [])
  useEffect(() => { if (ready) void SecureStore.setItemAsync(`${appScheme}.theme`, ui.theme).catch(() => {}) }, [ready, ui.theme])
  useEffect(() => { if (ready) void SecureStore.setItemAsync(`${appScheme}.notify`, ui.notify ? "on" : "off").catch(() => {}) }, [ready, ui.notify])
  // A sign-in ended from another client: asked when the app comes back and when the machine's wire closes, which is
  // the first thing a running app sees of it.
  const standing = useCallback((code?: string) => {
    void client.recoveryRoute(code).then(path => { if (path) navigate(path) }).catch(() => {})
  }, [client, navigate])
  useEffect(() => {
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active" && route.pathname !== "/account") standing()
      // Back in the app, the same standing is asked for again: a registration that failed without a network is made now.
      if (state === "active") void push.sync()
    })
    return () => subscription.remove()
  }, [standing, route.pathname, push])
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
  useEffect(() => { if (ready) void push.sync({ signedIn: !account, enabled: ui.notify }) }, [push, ready, account, ui.notify])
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
        : <Workspace customer={client} ui={ui} setUi={setUi} endpoint={cloudOrigin} place={screen} onPlace={onPlace} onOffline={standing} {...(profile ? { profile: { client, route, navigate } } : {})} />}
    </KeyboardAvoidingView>
  </SafeAreaView></SafeAreaProvider>
}
