import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { AccountClient, AccountError, billingDestination, planNotice, type AccountMethods, type AccountPlan, type AccountUser, type Balance, type Installation } from "./account-client.ts"
import { openExternal, openWorkspace, signOut, type Navigate } from "./account-navigation.ts"
import { Action, Field, Message, Note, Panel, WorkspaceLoading, accountStyles as styles } from "./account-ui.tsx"
import { SettingsPanel } from "./settings-sheet.tsx"
import { color, themedStyles } from "./theme"
import { shellOf, type DesktopPreferences } from "./shell.ts"
import type { UiState } from "./ui-state.ts"
import { AccountDataPanel } from "./account-data.tsx"

const dollars = (nano: string) => (Number(nano) / 1e9).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 })
const date = (value: string) => new Date(value).toLocaleDateString()
type Section = "account" | "appearance" | "plan" | "security" | "data" | "desktop"

/** The account page is a screen of the same app on every client: a back arrow, section pills and grouped
 * cards. Appearance is the same settings panel the chat opens; nothing is styled twice. */
export function AccountProfile({ client, route, navigate, ui, setUi, onBack }: {
  client: AccountClient; route: URL; navigate: Navigate
  ui: UiState; setUi: Dispatch<SetStateAction<UiState>>
  /** Returns to the workspace already open behind this page; without it, the workspace is opened afresh. */
  onBack?(): void
}) {
  const desktop = shellOf()?.desktopPreferences
  const sections: readonly (readonly [Section, string])[] = [["account", "Account"], ["appearance", "Appearance"], ["plan", "Plan & usage"], ["security", "Security"], ["data", "Your data"], ...(desktop ? [["desktop", "Desktop"] as const] : [])]
  const section: Section = sections.some(([key]) => key === route.hash.slice(1)) ? route.hash.slice(1) as Section : "account"
  const [settings, setSettings] = useState<DesktopPreferences & Readonly<{ cloud: string }>>()
  const [devOrigin, setDevOrigin] = useState("")
  useEffect(() => { if (desktop && section === "desktop") void desktop().then(value => { setSettings(value); setDevOrigin(value.devCloudOrigin) }).catch(() => {}) }, [desktop, section])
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
  const back = () => {
    if (onBack) { onBack(); return }
    void perform(async () => {
      setOpening(true)
      try { await openWorkspace(client, navigate) }
      finally { if (alive.current) setOpening(false) }
    })
  }
  const selected = plan?.plans.find(item => item.id === plan.current)
  const next = plan?.plans.find(item => item.id === plan.nextPlan)
  if (loading || opening) return <WorkspaceLoading />
  return <View style={styles.screen}>
    <View style={profile.bar}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back to Berry" disabled={busy} onPress={back} style={profile.back}>
        <Ionicons name="chevron-back" size={22} color={color.accent} />
        <Text style={profile.backText}>Chat</Text>
      </Pressable>
      <Text style={profile.title}>Account</Text>
      <View style={profile.back} />
    </View>
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.frame}>
        {user && <View style={profile.identity}>
          <View style={profile.avatar}><Text style={profile.avatarText}>{(user.name || user.email).slice(0, 1).toUpperCase()}</Text></View>
          <Text style={profile.name}>{user.name || user.email}</Text>
          <Text style={profile.email}>{user.email}</Text>
        </View>}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={profile.tabs}>
          {sections.filter(([key]) => key !== "data" || methods?.data || shellOf()?.exportData).map(([key, label]) =>
            <Action key={key} label={label} selected={section === key} onPress={() => { setMessage(""); navigate(`/profile#${key}`) }} />)}
        </ScrollView>
        <Message text={message} />
        {section === "plan" && !message && <Message text={planNotice(route.searchParams.get("notice")) ?? ""} />}
        {!loading && !user && <Action label="Retry profile" onPress={() => navigate("/account?next=profile", true)} />}
        {user && section === "data" && <AccountDataPanel client={client} email={user.email} enabled={methods?.data === true} />}
        {user && section === "account" && <>
          <Panel><Field label="Display name" value={name} onChange={setName} disabled={busy} />
            <Field label="Email" email value={user.email} readOnly />
            <Note>{user.emailVerified ? "Verified email" : "Email verification pending"} · Used to sign in and receive account notifications.</Note>
            <View style={styles.row}><Action label="Save changes" primary disabled={busy} onPress={() => void perform(async () => {
              if (!name.trim()) throw new Error("Enter a display name.")
              await client.request("/api/auth/update-user", { name: name.trim() }); setMessage("Profile saved.")
            })} /></View>
          </Panel>
          <Note>Your identity across Berry. Your local and cloud machines keep their own files.</Note>
        </>}
        {user && section === "appearance" && <Panel>
          <SettingsPanel appearance={{
            theme: ui.theme, mediaInDock: ui.mediaInDock, notify: ui.notify,
            onTheme: theme => setUi(held => ({ ...held, theme })),
            onMediaInDock: mediaInDock => setUi(held => ({ ...held, mediaInDock })),
            onNotify: notify => setUi(held => ({ ...held, notify })),
          }} />
        </Panel>}
        {user && section === "desktop" && desktop && <>
          <Panel><Text style={styles.subheading}>Background activity</Text>
            <Note>Keep Berry running when you close its window. Tasks continue on this computer. Use Quit Berry in the tray menu to stop the runtime and exit.</Note>
            <View style={styles.row}><Action label={settings?.background === false ? "Keep running in background" : "Stop Berry when closing the window"} disabled={busy || settings === undefined} onPress={() => void perform(async () => {
              setSettings(await desktop({ background: settings?.background === false }))
            })} /></View>
          </Panel>
          <Panel><Text style={styles.subheading}>Cloud</Text>
            <Note>{settings ? `This computer pairs with ${settings.cloud}. ` : ""}A dev Cloud is Berry Cloud run on this computer: switching pairs the same machine there, with its own sign-in. The tray menu has the same switch.</Note>
            <Field label="Dev Cloud address" value={devOrigin} onChange={setDevOrigin} url disabled={busy || settings === undefined}
              onSubmit={() => void perform(async () => { setSettings(await desktop({ devCloudOrigin: devOrigin })) })} />
            <View style={styles.row}>
              <Action label="Save address" disabled={busy || settings === undefined || devOrigin === settings.devCloudOrigin} onPress={() => void perform(async () => { setSettings(await desktop({ devCloudOrigin: devOrigin })) })} />
              <Action label={settings?.devCloud ? "Use Berry Cloud" : "Use the dev Cloud"} disabled={busy || settings === undefined} onPress={() => void perform(async () => { setSettings(await desktop({ devCloud: !settings?.devCloud })) })} />
            </View>
          </Panel>
        </>}
        {user && section === "security" && <>
          {methods?.emailDelivery && <Panel><Text style={styles.subheading}>Password</Text><Note>We’ll email you a secure link to set or reset your password.</Note>
            <View style={styles.row}><Action label="Send password reset email" disabled={busy} onPress={() => void perform(async () => {
              await client.request("/api/auth/request-password-reset", { email: user.email, redirectTo: client.origin + "/reset-password" }); setMessage("Check your email for a password reset link.")
            })} /></View></Panel>}
          <Panel><Text style={styles.subheading}>Local installations</Text><Note>Revoking access stops an installation from using your account’s AI allowance. Its local files stay on that computer.</Note>
            {!installations && <View style={styles.row}><Action label="Load installations" disabled={busy} onPress={() => void perform(readInstallations)} /></View>}
            {installations?.length === 0 && <Note>No active local installations.</Note>}
            {installations?.map(item => <View key={item.id} style={profile.installation}><Text style={styles.subheading}>{item.label}</Text>
              <Note>Added {new Date(item.createdAt).toLocaleString()} · expires {date(item.expiresAt)} · ID {item.id.slice(0, 8)}</Note>
              <View style={styles.row}><Action label="Revoke access" disabled={busy} onPress={() => void perform(async () => { await client.request(`/api/installations/${encodeURIComponent(item.id)}`, undefined, "DELETE"); await readInstallations() })} /></View></View>)}
          </Panel>
        </>}
        {user && section === "plan" && <>
          {!plan || !balance ? <View style={styles.row}><Action label="Load plans" disabled={busy} onPress={() => void perform(readPlan)} /></View> : <>
            <Panel><Text style={styles.subheading}>{selected?.name ?? "No active subscription"}{plan.development ? " · Development" : ""}</Text>
              {plan.expires && <Note>Credit expires {date(plan.expires)}</Note>}
              <View style={[styles.row, { gap: 24 }]}>{([['available', 'Available'], ['charged', 'Used'], ['held', 'In progress']] as const).map(([key, label]) => <View key={key}><Note>{label}</Note><Text style={profile.amount}>{dollars(balance[key])}</Text></View>)}</View>
              <Note>AI usage credit, shown in USD. Your subscription price includes the service as well.</Note>
              {plan.limits && <Note>Up to {plan.limits.concurrentInference} AI requests at once across Desktop and Cloud.</Note>}
              {plan.cancelsAt ? <Note>Subscription ends {date(plan.cancelsAt)}. Your paid period remains available until then, subject to refunds or payment disputes.</Note>
                : next && plan.renewsAt ? <Note>Next renewal: {next.name}, ${next.price} on {date(plan.renewsAt)}. New allowances start after payment.</Note> : null}
              {plan.changePending ? <Note>A plan change is being reconciled. Your paid allowance is unchanged; refresh billing before choosing another plan.</Note>
                : ["past_due", "unpaid", "incomplete"].includes(plan.subscriptionStatus ?? "") ? <Note>Payment needs attention. Open Manage subscription to update your payment method. An unpaid renewal does not add allowance.</Note>
                : Number(balance.deficit) > 0 ? <Note>Your allowance needs a billing review. Existing usage is preserved; contact support before continuing paid AI work.</Note> : null}
              <View style={styles.row}>
                {plan.portal && <Action label="Manage subscription" disabled={busy} onPress={() => billing("/api/billing/portal")} />}
                {plan.checkout && <Action label="Refresh billing" disabled={busy} onPress={() => void perform(refreshBilling)} />}
              </View>
            </Panel>
            <Text style={styles.subheading}>Plans</Text>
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
              : plan.checkout ? "Manage your subscription and payment details securely through Stripe." : "Subscriptions are not available for purchase yet."}</Note>
          </>}
        </>}
        {user && section === "account" && <View style={profile.leave}>
          <Pressable accessibilityRole="button" accessibilityLabel="Sign out" disabled={busy} onPress={() => void perform(() => signOut(client, navigate))} hitSlop={6}>
            <Text style={profile.leaveText}>Sign out of this computer</Text>
          </Pressable>
        </View>}
      </View>
    </ScrollView>
  </View>
}
const profile = themedStyles(() => ({
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, paddingVertical: 6, backgroundColor: color.surface, borderBottomWidth: 1, borderBottomColor: color.border },
  back: { minWidth: 76, flexDirection: "row", alignItems: "center", gap: 2, paddingVertical: 6, paddingRight: 8 },
  backText: { color: color.accent, fontSize: 15 },
  title: { color: color.ink, fontSize: 15, fontWeight: "700" },
  identity: { alignItems: "center", gap: 2, paddingVertical: 8 },
  avatar: { width: 72, height: 72, borderRadius: 36, backgroundColor: color.bubbleOut, alignItems: "center", justifyContent: "center", marginBottom: 6 },
  avatarText: { color: color.bubbleOutInk, fontSize: 28, fontWeight: "700" },
  name: { color: color.ink, fontSize: 18, fontWeight: "700" },
  email: { color: color.inkMuted, fontSize: 13 },
  tabs: { flexDirection: "row", gap: 8, paddingVertical: 2 },
  amount: { fontSize: 22, fontWeight: "600", color: color.ink },
  current: { color: color.accent, fontWeight: "600", fontSize: 12 },
  installation: { gap: 10, borderTopWidth: 1, borderColor: color.border, paddingTop: 12 },
  leave: { alignItems: "center", paddingTop: 28, paddingBottom: 8 },
  leaveText: { color: color.inkMuted, fontSize: 12 },
}))
