import { useCallback, useEffect, useRef, useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { AccountClient, AccountError, billingDestination, planNotice, type AccountMethods, type AccountPlan, type AccountSession, type AccountUser, type Balance } from "./account-client.ts"
import { openExternal, signOut, type Navigate } from "./account-navigation.ts"
import { Action, Field, Message, Note, Panel, WorkspaceLoading, accountStyles as styles } from "./account-ui.tsx"
import { color, themedStyles } from "./theme"
import { shellOf } from "./shell.ts"
import { AccountDataPanel } from "./account-data.tsx"
import { VoiceProfilePanel } from "./voice-profile-panel.tsx"
import { StorePurchases, usesNativePurchases } from "./store-purchases"
import { SupportPanel, NotificationPreferences, productEvent } from "./customer-panel"
import { MailAddressesPanel } from "./mail-panel"
import { remainingUsage, usageNotice } from "./account-usage.ts"
import { useActive } from "./use-active.ts"

const dollars = (nano: string) => (Number(nano) / 1e9).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 })
const date = (value: string) => new Date(value).toLocaleDateString()
type Section = "account" | "plan" | "security" | "voice" | "mail" | "data" | "support" | "notifications"

/** The account as a screen of the workspace on every client: the person's identity, plan, security and data as
 * section pills over grouped cards. The rail beside it is the way back; the screen's bar belongs to the workspace.
 * What this computer does and how the app looks stand in the settings, not here. */
export function AccountProfile({ client, route, navigate }: { client: AccountClient; route: URL; navigate: Navigate }) {
  const sections: readonly (readonly [Section, string])[] = [["account", "Account"], ["plan", "Plan & usage"], ["security", "Security"], ["voice", "Voice"], ["mail", "Email"], ["data", "Your data"], ["support", "Support"], ["notifications", "Notifications"]]
  const section: Section = sections.some(([key]) => key === route.hash.slice(1)) ? route.hash.slice(1) as Section : "account"
  const [user, setUser] = useState<AccountUser>()
  const [name, setName] = useState("")
  const [methods, setMethods] = useState<AccountMethods>()
  const [plan, setPlan] = useState<AccountPlan>()
  const [balance, setBalance] = useState<Balance>()
  const [usageDetails, setUsageDetails] = useState(false)
  const [planLoading, setPlanLoading] = useState(false)
  const readingPlan = useRef<Promise<void> | undefined>(undefined)
  const active = useActive()
  const [sessions, setSessions] = useState<readonly AccountSession[]>()
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const lock = useRef(false)
  const alive = useRef(true)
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
    if (readingPlan.current) return readingPlan.current
    setPlanLoading(true)
    const reading = (async () => {
      const [projection, usage] = await Promise.all([client.request<AccountPlan>("/api/account/plan"), client.request<Balance>("/api/usage")])
      if (alive.current) { setPlan(projection); setBalance(usage) }
    })().finally(() => { readingPlan.current = undefined; if (alive.current) setPlanLoading(false) })
    readingPlan.current = reading
    return reading
  }, [client])
  const readSessions = async () => {
    const values = await client.request<readonly AccountSession[]>("/api/account/sessions")
    if (alive.current) setSessions(values)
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
    if (!user || !active) return
    if (section === "plan") void readPlan().catch(fail)
    if (section === "security") void readSessions().catch(fail)
  }, [user, section, client, active])
  useEffect(() => {
    if (!user || section !== "plan" || !active) return
    const refresh = () => { if (globalThis.document?.visibilityState !== "hidden") void readPlan().catch(fail) }
    const timer = setInterval(refresh, 60_000)
    globalThis.addEventListener?.("focus", refresh)
    return () => { clearInterval(timer); globalThis.removeEventListener?.("focus", refresh) }
  }, [user, section, active, readPlan])
  const refreshBilling = async () => {
    if (plan?.stores?.managedBy) { await client.request("/api/store/sync", {}); await readPlan(); return }
    if (usesNativePurchases) { await readPlan(); return }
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
    if (path === "/api/billing/checkout") productEvent(client, "checkout_started")
    const { url } = await client.request<{ url: string }>(path, body)
    await openExternal(billingDestination(url))
  })
  const selected = plan?.plans.find(item => item.id === plan.current)
  useEffect(() => { if (user && section === "plan") productEvent(client, "paywall_viewed") }, [client, user?.id, section])
  const next = plan?.plans.find(item => item.id === plan.nextPlan)
  if (loading) return <WorkspaceLoading />
  return <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.frame}>
        {user && <View style={profile.identity}>
          <View style={profile.avatar}><Text style={profile.avatarText}>{(user.name || user.email).slice(0, 1).toUpperCase()}</Text></View>
          <Text style={profile.name}>{user.name || user.email}</Text>
          <Text style={profile.email}>{user.email}</Text>
        </View>}
        <View style={[profile.tabs, { flexDirection: "row", flexWrap: "wrap" }]}>
          {sections.filter(([key]) => key !== "data" || methods?.data || shellOf()?.exportData).map(([key, label]) =>
            <Action key={key} label={label} selected={section === key} onPress={() => { setMessage(""); navigate(`/profile#${key}`) }} />)}
        </View>
        {user && section === "support" && <SupportPanel key={user.id} client={client} />}
        {user && section === "notifications" && <NotificationPreferences key={user.id} client={client} />}
        <Message text={message} />
        {section === "plan" && !message && (!plan?.current || route.searchParams.get("notice") === "budget_exhausted" || route.searchParams.get("notice") === "budget_reconciliation_required") && <Message text={planNotice(route.searchParams.get("notice")) ?? ""} />}
        {!loading && !user && <Action label="Retry profile" onPress={() => navigate("/account?next=profile", true)} />}
        {user && section === "data" && <AccountDataPanel client={client} email={user.email} enabled={methods?.data === true} />}
        {user && section === "voice" && <VoiceProfilePanel client={client} />}
        {user && section === "mail" && <MailAddressesPanel key={user.id} client={client} />}
        {user && section === "account" && <>
          <Panel><Field label="Display name" value={name} onChange={setName} disabled={busy} />
            <Field label="Email" email value={user.email} readOnly />
            <Note>{user.emailVerified ? "Verified email" : "Email verification pending"} · Used to sign in and receive account notifications.</Note>
            <View style={styles.row}><Action label="Save changes" primary disabled={busy} onPress={() => void perform(async () => {
              if (!name.trim()) throw new Error("Enter a display name.")
              await client.request("/api/auth/update-user", { name: name.trim() }); setMessage("Profile saved.")
            })} /></View>
          </Panel>
          <Note>Your identity across Berry. Your local and cloud agents keep their own files.</Note>
        </>}
        {user && section === "security" && <>
          {methods?.emailDelivery && <Panel><Text style={styles.subheading}>Password</Text><Note>We’ll email you a secure link to set or reset your password.</Note>
            <View style={styles.row}><Action label="Send password reset email" disabled={busy} onPress={() => void perform(async () => {
              await client.request("/api/auth/request-password-reset", { email: user.email, redirectTo: client.origin + "/reset-password" }); setMessage("Check your email for a password reset link.")
            })} /></View></Panel>}
          <Panel><Text style={styles.subheading}>Where you’re signed in</Text><Note>Every browser, phone and computer signed in to your account. Signing one out ends its access at once, AI allowance included. Files on that computer stay there.</Note>
            {!sessions && <View style={styles.row}><Action label="Load sign-ins" disabled={busy} onPress={() => void perform(readSessions)} /></View>}
            {sessions?.map(item => <View key={item.id} style={profile.session}><Text style={styles.subheading}>{item.installation ?? item.client}</Text>
              <Note>{item.current ? "This device · " : ""}{item.installation ? `${item.client} · ` : ""}Signed in {date(item.createdAt)} · active {date(item.activeAt)}{item.address ? ` · ${item.address}` : ""}</Note>
              {!item.current && <View style={styles.row}><Action label="Sign out" disabled={busy} onPress={() => void perform(async () => { await client.request(`/api/account/sessions/${encodeURIComponent(item.id)}`, undefined, "DELETE"); await readSessions() })} /></View>}</View>)}
            {sessions && sessions.some(item => !item.current) && <View style={[styles.row, profile.session]}><Action label="Sign out everywhere else" disabled={busy} onPress={() => void perform(async () => { await client.request("/api/account/sessions", undefined, "DELETE"); await readSessions() })} /></View>}
          </Panel>
        </>}
        {user && section === "plan" && <>
          {!plan || !balance ? <View style={styles.row}><Action label={planLoading ? "Loading plans…" : "Load plans"} disabled={busy || planLoading} onPress={() => void perform(readPlan)} /></View> : <>
            <Panel><Text style={styles.subheading}>{plan.current === "staff" ? "Berry staff" : plan.current === "trial" ? "Free trial" : selected?.name ?? "No active subscription"}{plan.development ? " · Development" : ""}</Text>
              <Note>{usageNotice(plan, balance)}</Note>
              {plan.current && plan.expires && <Note>{plan.current === "trial" ? "Trial ends" : "Current allowance expires"} {new Date(plan.expires).toLocaleString()}</Note>}
              <Note>Usage remaining</Note><Text style={profile.amount}>{balance.unlimited ? "Unlimited" : remainingUsage(balance.available)}</Text>
              {!balance.unlimited && <Note>This is included usage, shown in USD, not an extra bill. Different tasks use different amounts.</Note>}
              <View style={styles.row}><Action label={planLoading ? "Refreshing usage…" : "Refresh usage"} disabled={busy || planLoading} onPress={() => void perform(readPlan)} />
                <Action label={usageDetails ? "Hide usage details" : "Usage details"} onPress={() => setUsageDetails(value => !value)} /></View>
              {usageDetails && <><View style={[styles.row, { gap: 24 }]}>{([['charged', 'Used since joining'], ['held', 'Reserved for work']] as const).map(([key, label]) => <View key={key}><Note>{label}</Note><Text style={profile.amount}>{dollars(balance[key])}</Text></View>)}</View>
                <Note>Reserved usage is set aside while a task finishes or its final cost is confirmed. Any unused part becomes available again.</Note></>}
              {plan.cancelsAt ? <Note>Subscription ends {date(plan.cancelsAt)}. Your paid period remains available until then, subject to refunds or payment disputes.</Note>
                : next && plan.renewsAt && !usesNativePurchases ? <Note>Next renewal: {next.name}, ${next.price} on {date(plan.renewsAt)}. New allowances start after payment.</Note> : null}
              {plan.changePending ? <Note>A plan change is being confirmed. Your current allowance has not changed. Refresh billing before choosing another plan.</Note>
                : ["past_due", "unpaid", "incomplete"].includes(plan.subscriptionStatus ?? "") ? <Note>Payment needs attention. Open Manage subscription to update your payment method. An unpaid renewal does not add allowance.</Note>
                : Number(balance.deficit) > 0 ? <Note>Your allowance needs a billing review. Existing usage is preserved; contact support before continuing paid AI work.</Note> : null}
              <View style={styles.row}>
                <Action label="Get billing help" onPress={() => navigate("/profile#support")} />
                {methods?.data && <Action label="Export your data" onPress={() => navigate("/profile#data")} />}
                {plan.portal && !usesNativePurchases && <Action label="Manage subscription" disabled={busy} onPress={() => billing("/api/billing/portal")} />}
                {(plan.checkout || plan.stores?.managedBy) && !usesNativePurchases && <Action label="Refresh billing" disabled={busy} onPress={() => void perform(refreshBilling)} />}
              </View>
            </Panel>
            {!balance.unlimited && usesNativePurchases && <StorePurchases client={client} plan={plan} account={user.id} refresh={readPlan} />}
            {plan.stores?.managedBy && !usesNativePurchases && <Note>Your subscription is managed through {plan.stores.managedBy === "apple" ? "the App Store" : "Google Play"}. Open that store account to manage it.</Note>}
            {!balance.unlimited && !usesNativePurchases && !plan.stores?.managedBy && <><Text style={styles.subheading}>Plans</Text>
            {plan.plans.filter(item => item.price > 0).map(item => <Panel key={item.id}>
              <View style={styles.row}><Text style={styles.subheading}>{item.name}</Text>{item.id === plan.current && <Text style={profile.current}>Current plan</Text>}</View>
              <Text style={profile.amount}>${item.price}<Text style={styles.note}> / month</Text></Text>
              <Note>${Number(item.allowance) / 1e9} monthly AI allowance</Note>
              <View style={styles.row}>
                {plan.canChange ? item.id === plan.nextPlan ? <Note>Selected for next renewal</Note> : <Action label="Choose for next renewal" disabled={busy || plan.changePending} onPress={() => void perform(async () => {
                  await client.request("/api/billing/change", { plan: item.id }); await readPlan(); setMessage(`${item.name} selected for next renewal. Your current allowance has not changed.`)
                })} /> : plan.checkout && !["active", "past_due", "unpaid", "paused", "incomplete"].includes(plan.subscriptionStatus ?? "")
                  ? <Action label={plan.sandbox ? "Try sandbox checkout" : "Subscribe"} primary disabled={busy} onPress={() => billing("/api/billing/checkout", { plan: item.id })} />
                  : <Note>{plan.checkout ? "Manage your existing subscription first." : "Coming soon"}</Note>}
              </View>
            </Panel>)}
            <Note>{plan.sandbox ? "Stripe sandbox: use test payment details. No real payment is collected. Plan changes apply at the next renewal, with no charge today. Confirmed refunds reduce allowance; payment disputes can suspend it."
              : plan.development ? "Development account: usage is metered against test credit. Billing is not connected; no payment is collected."
              : plan.checkout ? "Manage your subscription and payment details securely through Stripe." : "Subscriptions are not available for purchase yet."}</Note></>}
          </>}
        </>}
        {user && section === "account" && <View style={profile.leave}>
          <Pressable accessibilityRole="button" accessibilityLabel="Sign out" disabled={busy} onPress={() => void perform(() => signOut(client, navigate))} hitSlop={6}>
            <Text style={profile.leaveText}>Sign out of this account</Text>
          </Pressable>
        </View>}
      </View>
    </ScrollView>
}
const profile = themedStyles(() => ({
  identity: { alignItems: "center", gap: 2, paddingVertical: 8 },
  avatar: { width: 72, height: 72, borderRadius: 36, backgroundColor: color.bubbleOut, alignItems: "center", justifyContent: "center", marginBottom: 6 },
  avatarText: { color: color.bubbleOutInk, fontSize: 28, fontWeight: "700" },
  name: { color: color.ink, fontSize: 18, fontWeight: "700" },
  email: { color: color.inkMuted, fontSize: 13 },
  tabs: { flexDirection: "row", gap: 8, paddingVertical: 2 },
  amount: { fontSize: 22, fontWeight: "600", color: color.ink },
  current: { color: color.accent, fontWeight: "600", fontSize: 12 },
  session: { gap: 10, borderTopWidth: 1, borderColor: color.border, paddingTop: 12 },
  leave: { alignItems: "center", paddingTop: 28, paddingBottom: 8 },
  leaveText: { color: color.inkMuted, fontSize: 12 },
}))
