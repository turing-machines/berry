import { useCallback, useEffect, useRef, useState } from "react"
import { ScrollView, Text, View, useWindowDimensions } from "react-native"
import { AccountClient, AccountError, billingDestination, planNotice, type AccountMethods, type AccountPlan, type AccountUser, type Balance, type Installation } from "./account-client.ts"
import { openExternal, openWorkspace, signOut, type Navigate } from "./account-navigation.ts"
import { Action, Field, Message, Note, Panel, WorkspaceLoading, accountStyles as styles } from "./account-ui.tsx"
import { color, themedStyles } from "./theme"
import type { UiState } from "./ui-state.ts"
import { shellOf } from "./shell.ts"
import { DesktopUpdates } from "./desktop-updates.tsx"
import { AccountDataPanel } from "./account-data.tsx"

const dollars = (nano: string) => (Number(nano) / 1e9).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 })
const date = (value: string) => new Date(value).toLocaleDateString()

export function AccountProfile({ client, route, navigate, theme, onTheme }: {
  client: AccountClient; route: URL; navigate: Navigate; theme: UiState["theme"]; onTheme(value: UiState["theme"]): void
}) {
  const desktop = shellOf()?.desktopPreferences
  const section = ["account", "plan", "security", "data", "appearance", ...(desktop ? ["desktop"] : [])].includes(route.hash.slice(1)) ? route.hash.slice(1) : "account"
  const [background, setBackground] = useState<boolean>()
  useEffect(() => { if (desktop && section === "desktop") void desktop().then(value => setBackground(value.background)).catch(() => {}) }, [desktop, section])
  const [user, setUser] = useState<AccountUser>()
  const [name, setName] = useState("")
  const [methods, setMethods] = useState<AccountMethods>()
  const [plan, setPlan] = useState<AccountPlan>()
  const [balance, setBalance] = useState<Balance>()
  const [installations, setInstallations] = useState<readonly Installation[]>()
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState(false)
  const lock = useRef(false)
  const alive = useRef(true)
  const { width } = useWindowDimensions()
  const narrow = width < 760
  const fail = (error: unknown) => {
    if (!alive.current) return
    if (error instanceof AccountError && error.status === 401) navigate("/account?next=profile", true)
    else setMessage(error instanceof Error ? error.message : "Unable to load your account. Please try again.")
  }
  const perform = async (action: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setMessage("")
    try { await action() } catch (error) { fail(error) }
    finally { lock.current = false; if (alive.current) setBusy(false) }
  }
  const readPlan = useCallback(async () => {
    const [projection, usage] = await Promise.all([client.request<AccountPlan>("/api/account/plan"), client.request<Balance>("/api/usage")])
    if (alive.current) { setPlan(projection); setBalance(usage) }
  }, [client])
  const readInstallations = async () => {
    const values = await client.request<readonly Installation[]>("/api/installations")
    if (alive.current) setInstallations(values.filter(item => !item.revokedAt && new Date(item.expiresAt).getTime() > Date.now()))
  }
  useEffect(() => {
    alive.current = true
    let cancelled = false
    void (async () => {
      try {
        const [session, configuration] = await Promise.all([client.session(), client.methods()])
        if (cancelled) return
        if (!session) { navigate("/account?next=profile", true); return }
        setUser(session.user); setName(session.user.name); setMethods(configuration)
      } catch (error) { if (!cancelled) fail(error) }
      finally { if (!cancelled) setLoading(false) }
    })()
    return () => { cancelled = true; alive.current = false }
  }, [client])
  useEffect(() => {
    if (!user) return
    if (section === "plan") void readPlan().catch(fail)
    if (section === "security") void readInstallations().catch(fail)
  }, [user, section, client])
  const refreshBilling = async () => {
    if (!plan?.checkout) return
    await client.request("/api/billing/sync", {}); await readPlan()
  }
  useEffect(() => {
    if (section !== "plan" || !plan?.checkout) return
    const focus = () => { void perform(refreshBilling) }
    focus()
    globalThis.addEventListener?.("focus", focus)
    return () => globalThis.removeEventListener?.("focus", focus)
  }, [section, plan?.checkout, client])
  const billing = (path: string, body: unknown = {}) => void perform(async () => {
    const { url } = await client.request<{ url: string }>(path, body)
    await openExternal(billingDestination(url))
  })
  const selected = plan?.plans.find(item => item.id === plan.current)
  const next = plan?.plans.find(item => item.id === plan.nextPlan)
  if (loading || opening) return <WorkspaceLoading />
  return <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <View style={[styles.frame, !narrow && { flexDirection: "row", gap: 48 }]}>
      <View style={[profile.navigation, !narrow && { width: 220 }]}>
        <Text style={styles.brand}>Berry</Text><Note>Your settings</Note>
        <View style={narrow ? styles.row : profile.menu}>
          {([['account', 'Account', 'person-outline'], ['plan', 'Plan & usage', 'card-outline'], ['security', 'Security', 'shield-checkmark-outline'], ['appearance', 'Appearance', 'color-palette-outline']] as const).map(([key, label, icon]) =>
            <Action key={key} label={label} icon={icon} selected={section === key} onPress={() => { setMessage(""); navigate(`/profile#${key}`) }} />)}
          {desktop && <Action label="Desktop" icon="desktop-outline" selected={section === "desktop"} onPress={() => { setMessage(""); navigate("/profile#desktop") }} />}
          {(methods?.data || shellOf()?.exportData) && <Action label="Your data" icon="archive-outline" selected={section === "data"} onPress={() => { setMessage(""); navigate("/profile#data") }} />}
        </View>
        <Action label="Back to Berry" icon="arrow-back-outline" disabled={busy} onPress={() => void perform(async () => {
          setOpening(true)
          try { await openWorkspace(client, navigate) }
          finally { if (alive.current) setOpening(false) }
        })} />
        <Action label="Sign out" icon="log-out-outline" disabled={busy} onPress={() => void perform(() => signOut(client, navigate))} />
      </View>
      <View style={profile.main}>
        <Message text={message} />
        {section === "plan" && !message && <Message text={planNotice(route.searchParams.get("notice")) ?? ""} />}
        {!loading && !user && <Action label="Retry profile" onPress={() => navigate("/account?next=profile", true)} />}
        {user && section === "data" && <AccountDataPanel client={client} email={user.email} enabled={methods?.data === true} />}
        {user && section === "account" && <>
          <Text style={styles.heading}>Account</Text><Note>Your identity across Berry. Your local and cloud machines keep their own files.</Note>
          <Panel><Field label="Display name" value={name} onChange={setName} disabled={busy} />
            <Field label="Email" email value={user.email} readOnly />
            <Note>{user.emailVerified ? "Verified email" : "Email verification pending"} · Used to sign in and receive account notifications.</Note>
            <Action label="Save changes" primary disabled={busy} onPress={() => void perform(async () => {
              if (!name.trim()) throw new Error("Enter a display name.")
              await client.request("/api/auth/update-user", { name: name.trim() }); setMessage("Profile saved.")
            })} />
          </Panel>
        </>}
        {user && section === "appearance" && <>
          <Text style={styles.heading}>Appearance</Text><Note>One theme for your workspace, account and plans.</Note>
          <Panel><Text style={styles.subheading}>Theme</Text><View style={styles.row}>
            {(["system", "light", "dark"] as const).map(value => <Action key={value} label={value[0]!.toUpperCase() + value.slice(1)} selected={theme === value} onPress={() => onTheme(value)} />)}
          </View></Panel>
        </>}
        {user && section === "desktop" && desktop && <>
          <Text style={styles.heading}>Desktop</Text>
          <DesktopUpdates />
          <Panel><Text style={styles.subheading}>Background activity</Text>
            <Note>Keep Berry running when you close its window. Tasks continue on this computer. Use Quit Berry in the tray menu to stop the runtime and exit.</Note>
            <Action label={background === false ? "Keep running in background" : "Stop Berry when closing the window"} disabled={busy || background === undefined} onPress={() => void perform(async () => {
              const value = await desktop({ background: !background }); setBackground(value.background)
            })} />
          </Panel>
        </>}
        {user && section === "security" && <>
          <Text style={styles.heading}>Security</Text><Note>Manage sign-in and access to your account’s AI allowance.</Note>
          {methods?.emailDelivery && <Panel><Text style={styles.subheading}>Password</Text><Note>We’ll email you a secure link to set or reset your password.</Note>
            <Action label="Send password reset email" disabled={busy} onPress={() => void perform(async () => {
              await client.request("/api/auth/request-password-reset", { email: user.email, redirectTo: client.origin + "/reset-password" }); setMessage("Check your email for a password reset link.")
            })} /></Panel>}
          <Panel><Text style={styles.subheading}>Local installations</Text><Note>Revoking access stops an installation from using your account’s AI allowance. Its local files stay on that computer.</Note>
            {!installations && <Action label="Load installations" disabled={busy} onPress={() => void perform(readInstallations)} />}
            {installations?.length === 0 && <Note>No active local installations.</Note>}
            {installations?.map(item => <View key={item.id} style={profile.installation}><Text style={styles.subheading}>{item.label}</Text>
              <Note>Added {new Date(item.createdAt).toLocaleString()} · expires {date(item.expiresAt)} · ID {item.id.slice(0, 8)}</Note>
              <Action label="Revoke access" disabled={busy} onPress={() => void perform(async () => { await client.request(`/api/installations/${encodeURIComponent(item.id)}`, undefined, "DELETE"); await readInstallations() })} /></View>)}
          </Panel>
        </>}
        {user && section === "plan" && <>
          <Text style={styles.heading}>Plan & usage</Text><Note>One plan for your account. Desktop and cloud share the same usage balance.</Note>
          {!plan || !balance ? <Action label="Load plans" disabled={busy} onPress={() => void perform(readPlan)} /> : <>
            <Panel><Text style={styles.subheading}>{selected?.name ?? "No active subscription"}{plan.development ? " · Development" : ""}</Text>
              {plan.expires && <Note>Credit expires {date(plan.expires)}</Note>}
              <View style={[styles.row, { gap: 28 }]}>{([['available', 'Available'], ['charged', 'Used'], ['held', 'In progress']] as const).map(([key, label]) => <View key={key}><Note>{label}</Note><Text style={profile.amount}>{dollars(balance[key])}</Text></View>)}</View>
              <Note>AI usage credit, shown in USD. Your subscription price includes the service as well.</Note>
              {plan.limits && <Note>Up to {plan.limits.concurrentInference} AI requests at once across Desktop and Cloud.</Note>}
              {plan.cancelsAt ? <Note>Subscription ends {date(plan.cancelsAt)}. Your paid period remains available until then, subject to refunds or payment disputes.</Note>
                : next && plan.renewsAt ? <Note>Next renewal: {next.name}, ${next.price} on {date(plan.renewsAt)}. New allowances start after payment.</Note> : null}
              {plan.changePending ? <Note>A plan change is being reconciled. Your paid allowance is unchanged; refresh billing before choosing another plan.</Note>
                : ["past_due", "unpaid", "incomplete"].includes(plan.subscriptionStatus ?? "") ? <Note>Payment needs attention. Open Manage subscription to update your payment method. An unpaid renewal does not add allowance.</Note>
                : Number(balance.deficit) > 0 ? <Note>Your allowance needs a billing review. Existing usage is preserved; contact support before continuing paid AI work.</Note> : null}
            </Panel>
            <View style={styles.row}>
              {plan.portal && <Action label="Manage subscription" disabled={busy} onPress={() => billing("/api/billing/portal")} />}
              {plan.checkout && <Action label="Refresh billing" disabled={busy} onPress={() => void perform(refreshBilling)} />}
            </View>
            <Text style={styles.subheading}>Plans</Text>
            <View style={profile.plans}>{plan.plans.filter(item => item.price > 0).map(item => <View key={item.id} style={profile.plan}><Panel>
              <Text style={styles.subheading}>{item.name}</Text><Text style={profile.amount}>${item.price}<Text style={styles.note}> / month</Text></Text>
              <Note>${Number(item.allowance) / 1e9} monthly AI allowance</Note>
              {item.id === plan.current && <Text style={profile.current}>Current plan</Text>}
              {plan.canChange ? item.id === plan.nextPlan ? <Note>Selected for next renewal</Note> : <Action label="Choose for next renewal" disabled={busy || plan.changePending} onPress={() => void perform(async () => {
                await client.request("/api/billing/change", { plan: item.id }); await readPlan(); setMessage(`${item.name} selected for next renewal. Your current allowance has not changed.`)
              })} /> : plan.checkout && !["active", "past_due", "unpaid", "paused", "incomplete"].includes(plan.subscriptionStatus ?? "")
                ? <Action label={plan.sandbox ? "Try sandbox checkout" : "Subscribe"} primary disabled={busy} onPress={() => billing("/api/billing/checkout", { plan: item.id })} />
                : <Note>{plan.checkout ? "Manage your existing subscription first." : "Coming soon"}</Note>}
            </Panel></View>)}</View>
            <Note>{plan.sandbox ? "Stripe sandbox: use test payment details. No real payment is collected. Plan changes apply at the next renewal, with no charge today. Confirmed refunds reduce allowance; payment disputes can suspend it."
              : plan.development ? "Development account: usage is metered against test credit. Billing is not connected; no payment is collected."
              : plan.checkout ? "Manage your subscription and payment details securely through Stripe." : "Subscriptions are not available for purchase yet."}</Note>
          </>}
        </>}
      </View>
    </View>
  </ScrollView>
}
const profile = themedStyles(() => ({
  navigation: { gap: 14 }, menu: { gap: 6, paddingVertical: 16 },
  main: { flex: 1, minWidth: 0, gap: 18 }, plans: { flexDirection: "row", flexWrap: "wrap", gap: 14 },
  plan: { flexGrow: 1, flexBasis: 210, minWidth: 0 }, amount: { fontSize: 23, fontWeight: "600", color: color.ink },
  current: { color: color.accent, fontWeight: "600" }, installation: { gap: 14, borderTopWidth: 1, borderColor: color.border, paddingTop: 16 },
}))
