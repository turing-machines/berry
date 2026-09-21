import { useEffect, useRef, useState } from "react"
import { ActivityIndicator, Image, ScrollView, Text, View, useWindowDimensions } from "react-native"
import { AccountClient, AccountError, desktopCallback, planNotice, type AccountMethods } from "./account-client.ts"
import { openExternal, openWorkspace, type Navigate } from "./account-navigation.ts"
import { Action, Field, Message, Note, WorkspaceLoading, accountStyles as styles } from "./account-ui.tsx"
import { shellOf } from "./shell.ts"
import { color, themedStyles } from "./theme"

type Mode = "signin" | "signup" | "forgot" | "reset"

// The original welcome composition leaves the center clear for the headline.
const berries = [
  { top: "8%", right: "16%", size: 80, rotate: "12deg", compact: { right: "9%", size: 64 } },
  { top: "15%", left: "8%", size: 54, rotate: "-15deg", compact: { left: "0%", size: 44 } },
  { top: "35%", right: "6%", size: 44, rotate: "-20deg", compact: { right: "-5%", size: 36 } },
  { top: "70%", left: "6%", size: 76, rotate: "10deg", compact: { left: "-5%", size: 60 } },
  { top: "82%", right: "14%", size: 50, rotate: "-12deg", compact: { right: "5%", size: 40 } },
] as const

export function AccountEntry({ client, route, navigate }: { client: AccountClient; route: URL; navigate: Navigate }) {
  const { width, height } = useWindowDimensions()
  const compact = width <= 600
  const [mode, setMode] = useState<Mode>(route.pathname === "/reset-password" && route.searchParams.get("token") ? "reset" : "signin")
  const [methods, setMethods] = useState<AccountMethods>()
  const [expanded, setExpanded] = useState(mode === "reset")
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(false)
  const [checking, setChecking] = useState(true)
  const [external, setExternal] = useState(false)
  const lock = useRef(false)
  const attempt = useRef(0)
  const startedProvider = useRef<string | undefined>(undefined)
  const alive = useRef(true)
  const errorText = (error: unknown) => error instanceof Error ? error.message : "Unable to complete sign-in. Please try again."
  const callback = (): string => {
    const url = new URL("/account", client.origin)
    const desktop = desktopCallback(route.searchParams.get("desktop"))
    if (desktop) url.searchParams.set("desktop", desktop.href)
    if (route.searchParams.get("next") === "profile") url.searchParams.set("next", "profile")
    return url.href
  }
  const cancel = async () => {
    attempt.current++
    setExternal(false)
    if (external) await shellOf()?.cancelSocialSignIn?.()
  }
  const perform = async (action: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setMessage("")
    try { await cancel(); await action() }
    catch (error) {
      if (alive.current && error instanceof AccountError && planNotice(error.code)) navigate(`/profile?notice=${encodeURIComponent(error.code!)}#plan`, true)
      else if (alive.current) setMessage(errorText(error))
    }
    finally { lock.current = false; if (alive.current) setBusy(false) }
  }
  const enter = async (configuration: AccountMethods) => {
    if (!alive.current) return
    setOpening(true)
    const desktop = desktopCallback(route.searchParams.get("desktop"))
    if (desktop) {
      const { token } = await client.request<{ token: string }>("/api/auth/one-time-token/generate")
      desktop.searchParams.set("token", token)
      await openExternal(desktop.href)
    } else if (route.searchParams.get("next") === "profile" || (!configuration.workspace && !shellOf())) navigate("/profile", true)
    else await openWorkspace(client, navigate)
  }
  const social = async (provider: string) => {
    if (!methods || lock.current || external) return
    if (client.socialSignIn) {
      await perform(async () => { await client.socialSignIn!(provider); await enter(methods) })
      return
    }
    const shell = shellOf()
    if (shell?.socialSignIn) {
      const current = ++attempt.current
      setExternal(true); setMessage("")
      try {
        const result = await shell.socialSignIn(provider)
        if (!alive.current || current !== attempt.current) return
        setExternal(false)
        if (!result.ok) throw new Error(result.error)
        await perform(() => enter(methods))
      } catch (error) { if (alive.current && current === attempt.current) setMessage(errorText(error)) }
      finally { if (alive.current && current === attempt.current) setExternal(false) }
    } else await perform(async () => {
      const result = await client.request<{ url: string }>("/api/auth/sign-in/social", { provider, callbackURL: callback() })
      await openExternal(result.url)
    })
  }
  const initialize = async () => {
    const configuration = await client.methods()
    if (!alive.current) return
    setMethods(configuration)
    desktopCallback(route.searchParams.get("desktop"))
    const session = mode === "reset" ? null : await client.session()
    if (!alive.current) return
    if (session) await enter(configuration)
    else if (route.searchParams.has("error")) setMessage("Sign-in could not be completed. Please try again.")
  }
  useEffect(() => {
    alive.current = true
    void perform(initialize).finally(() => { if (alive.current) setChecking(false) })
    return () => { alive.current = false; attempt.current++; void shellOf()?.cancelSocialSignIn?.() }
  }, [client])
  // Provider-specific native callbacks can start the selected method after discovery.
  useEffect(() => {
    const provider = route.searchParams.get("provider")
    if (methods && !busy && !opening && provider && startedProvider.current !== provider && route.searchParams.has("desktop") && methods.providers.includes(provider)) {
      startedProvider.current = provider
      void social(provider)
    }
  }, [methods, busy, opening])
  const submit = () => void perform(async () => {
    if (mode !== "reset" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new Error("Enter a valid email address.")
    if ((mode === "signup" || mode === "reset") && (password.length < 12 || password.length > 128)) throw new Error("Use a password with 12 to 128 characters.")
    if (mode === "signin" && !password) throw new Error("Enter your password.")
    if (mode === "signup" && !name.trim()) throw new Error("Enter your name.")
    if (mode === "signin") {
      await client.request("/api/auth/sign-in/email", { email: email.trim(), password })
      setPassword(""); await enter(methods!)
    } else if (mode === "signup") {
      const result = await client.request<{ token?: string }>("/api/auth/sign-up/email", { name: name.trim(), email: email.trim(), password, callbackURL: callback() })
      setPassword(""); setMode("signin")
      if (result.token) await enter(methods!)
      else setMessage("Check your email to verify your address, then sign in.")
    } else if (mode === "forgot") {
      await client.request("/api/auth/request-password-reset", { email: email.trim(), redirectTo: client.origin + "/reset-password" })
      setMessage("If an account exists for this email, a reset link will arrive shortly.")
    } else {
      await client.request("/api/auth/reset-password", { token: route.searchParams.get("token"), newPassword: password })
      setPassword(""); setMode("signin"); navigate("/account", true)
      setMessage("Password updated. Sign in with your new password.")
    }
  })
  const title = { signin: "Welcome back", signup: "Create your account", forgot: "Reset your password", reset: "Choose a new password" }[mode]
  const submitLabel = { signin: "Sign in", signup: "Create account", forgot: "Send reset link", reset: "Save password" }[mode]
  if (checking || (opening && busy)) return <WorkspaceLoading />
  if (opening) return <View style={[entry.recovery, styles.screen]}>
    <View style={entry.actions}>
      <Message text={message} />
      <Action label="Try again" icon="refresh-outline" onPress={() => void perform(() => enter(methods!))} primary />
      <Action label="Manage your profile" icon="person-circle-outline" onPress={() => navigate("/profile")} />
    </View>
  </View>
  return <ScrollView style={styles.screen} contentContainerStyle={[entry.container, compact && { paddingHorizontal: 28 }]} keyboardShouldPersistTaps="handled">
    <View style={[entry.body, { minHeight: height }]}>
      <View pointerEvents="none" aria-hidden style={[entry.berries, { height: expanded ? 300 : height * 0.72 }]}>
        {berries.map(({ compact: small, ...berry }, index) => {
          if (compact && expanded && index >= 2) return null
          const { size, rotate, ...position } = compact ? { ...berry, ...small } : berry
          return <Image key={index} source={require("../assets/strawberry.png")} accessible={false} resizeMode="contain"
            style={{ position: "absolute", ...position, width: size, height: size, transform: [{ rotate }] }} />
        })}
      </View>
      <View style={[entry.access, { minHeight: height - 100 }]}>
        <View style={[entry.hero, compact && { minHeight: 310, paddingHorizontal: 0 }, expanded && { minHeight: 230, paddingBottom: 30 }]}>
          <Text style={[entry.headline, { fontSize: expanded ? 40 : Math.max(44, Math.min(68, width * 0.06)), lineHeight: (expanded ? 40 : Math.max(44, Math.min(68, width * 0.06))) * 1.08 }]}>finally,{"\n"}someone{"\n"}who listens.</Text>
        </View>
        <View style={entry.actions}>
          {(!expanded || mode === "signin" || mode === "signup") && <>
            {(["apple", "google"] as const).map(provider => <Action key={provider} icon={provider === "apple" ? "logo-apple" : "logo-google"} label={`Continue with ${provider === "apple" ? "Apple" : "Google"}`} disabled={!methods?.providers.includes(provider) || busy || external} onPress={() => void social(provider)} />)}
          </>}
          {!expanded && <Action label="Continue with Email" icon="mail-outline" disabled={!methods?.providers.includes("email") || busy} onPress={() => setExpanded(true)} />}
          {expanded && <>
            <Text style={styles.subheading}>{title}</Text>
            {mode === "signup" && <Field label="Name" value={name} onChange={setName} disabled={busy} onSubmit={submit} />}
            {mode !== "reset" && <Field label="Email" value={email} onChange={setEmail} email disabled={busy} onSubmit={submit} />}
            {mode !== "forgot" && <Field label="Password" value={password} onChange={setPassword} password disabled={busy} onSubmit={submit} />}
            <Action id="account-submit" label={submitLabel} primary disabled={busy || !methods?.providers.includes("email")} onPress={submit} />
            <Action label={mode === "signin" ? "Create an account" : "Back to sign in"} disabled={busy} onPress={() => { void cancel(); setMode(mode === "signin" ? "signup" : "signin"); setMessage("") }} />
            {mode === "signin" && methods?.emailDelivery && <>
              <Action label="Forgot password?" disabled={busy} onPress={() => setMode("forgot")} />
              <Action label="Resend verification email" disabled={busy} onPress={() => void perform(async () => {
                if (!email.trim()) throw new Error("Enter your email address first.")
                await client.request("/api/auth/send-verification-email", { email: email.trim(), callbackURL: callback() }); setMessage("Check your email for a verification link.")
              })} />
            </>}
          </>}
          {external && <><Note>Continue in your browser. If you closed it or saw an error, cancel or use email.</Note><Action label="Cancel browser sign-in" onPress={() => void perform(async () => {})} /></>}
          {methods && !methods.providers.includes("apple") && <Note>Apple sign-in is unavailable in this environment.</Note>}
          {busy && <ActivityIndicator color={color.accent} />}
          <Message text={message} />
          {!methods && !busy && <Action label="Retry connection" onPress={() => void perform(initialize)} />}
        </View>
      </View>
    </View>
  </ScrollView>
}
const entry = themedStyles(() => ({
  container: { flexGrow: 1, paddingHorizontal: 24, alignItems: "center" },
  body: { width: "100%", maxWidth: 880, paddingVertical: 30 },
  berries: { position: "absolute", top: 0, left: 0, right: 0 },
  access: { alignItems: "center", flexGrow: 1 },
  hero: { flex: 1, width: "100%", minHeight: 340, alignItems: "center", justifyContent: "center", paddingTop: 36, paddingHorizontal: 24, paddingBottom: 64 },
  headline: { color: color.ink, fontWeight: "800", letterSpacing: -2, textAlign: "center" },
  actions: { width: "100%", maxWidth: 380, gap: 14 },
  recovery: { flex: 1, alignItems: "center", justifyContent: "center", padding: 28 },
}))
