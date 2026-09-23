import { Ionicons } from "@expo/vector-icons"
import { createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { Modal, ScrollView, Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native"
import { CustomerContext, SupportPanel } from "./customer-panel"
import { Action, accountStyles } from "./account-ui.tsx"
import { AuxDock } from "./aux-dock.tsx"
import { BrowserLayer, type Slot } from "./browser-layer.tsx"
import type { DockContent, MediaEntry } from "./presentation-types.ts"
import { planNotice, type AccountClient } from "./account-client.ts"
import type { Navigate } from "./account-navigation.ts"
import { AccountProfile } from "./account-profile.tsx"
import { WorkspaceLoading } from "./account-ui.tsx"
import { Viewer } from "./attachments.tsx"
import { ChatPane } from "./chat-pane.tsx"
import { DeviceStorage } from "./device-storage"
import { resolveDock, WorkspacePresentation } from "./workspace-presentation.ts"
import { PresentationLifecycleContext, WorkspacePresentationContext, usePresentationSnapshot } from "./presentation-context.tsx"
import { CoalescedStore } from "./coalesced-store.ts"
import { documentOf, useKeydown } from "./dom.ts"
import { defaultEndpoint } from "./endpoint.ts"
import { MediaControls } from "./media-controls.tsx"
import { workStatus } from "./feed-rows.ts"
import { PROSE_CSS } from "./prose.ts"
import { Rail, RAIL_WIDTH, type Place } from "./rail.tsx"
import { SettingsScreen } from "./settings-screen.tsx"
import { DesktopUpdates } from "./desktop-updates.tsx"
import { shellOf } from "./shell.ts"
import { Splitter } from "./splitter-view.tsx"
import { settleWidth } from "./splitter.ts"
import { color, themedStyles } from "./theme"
import { DEFAULT_UI_STATE, uiStore, withSeen, type UiState } from "./ui-state.ts"
import { useNotices } from "./notices.ts"
import { useMachine } from "./use-machine.ts"
import { screenLinks } from "./screen-link.ts"

export type { Place } from "./rail.tsx"

const entryDocument = documentOf()
const HOST_ENDPOINT = entryDocument?.querySelector('meta[name="berry-server"]')?.getAttribute("content")
const DEFAULT_URL = defaultEndpoint(HOST_ENDPOINT, entryDocument?.baseURI)
const PROFILE = entryDocument?.querySelector('meta[name="berry-profile"]')?.getAttribute("content")
const NARROW_BREAKPOINT = 700
/** The floating controls stand this tall over the feed; the feed begins below them. */
export const CONTROLS_HEIGHT = 64
// The desktop window has no title bar of its own: the strip the controls float in, the rail and the dock's tab row
// drag the window, their buttons excepted, and whatever stands at the window's right edge keeps clear of the
// caption buttons the shell paints there. A browser knows no titlebar area and the paddings fall to nothing.
const CAPTION_GAP = "calc(100vw - env(titlebar-area-x,0px) - env(titlebar-area-width,100vw))"
const SHELL_CHROME_CSS = [
  `#berry-titlebar,#berry-rail,#berry-dock-tabs{-webkit-app-region:drag;app-region:drag}`,
  `#berry-titlebar [role="button"],#berry-rail [role="button"],#berry-dock-tabs [role="button"]{-webkit-app-region:no-drag;app-region:no-drag}`,
  `#berry-titlebar:not([data-rail]){padding-left:calc(12px + env(titlebar-area-x,0px))}`,
  `#berry-titlebar[data-rail]{padding-left:calc(12px + max(0px, env(titlebar-area-x,0px) - ${RAIL_WIDTH}px))}`,
  `#berry-titlebar[data-edge]{padding-right:calc(12px + ${CAPTION_GAP})}`,
  `#berry-dock-tabs{padding-right:calc(7px + ${CAPTION_GAP})}`,
  // A full-screen viewer's head stands under the desktop window's caption buttons and traffic lights unless it keeps
  // the same gaps the title bar keeps (2026-09-22: a diagram's Close stood under the window's own buttons).
  `#berry-viewer-head{padding-left:calc(18px + env(titlebar-area-x,0px));padding-right:calc(18px + ${CAPTION_GAP});min-height:calc(20px + env(titlebar-area-height,0px))}`,
].join("\n")

/** The account page's way to its data and its own route: present while the app stands at the profile. */
export type ProfileRoute = Readonly<{ client: AccountClient; route: URL; navigate: Navigate }>

/** One app, one tree: the rail at the left is always in view, and the place selected there fills the workspace
 * beside it. The chat keeps its dock and floating controls; the settings and the account are screens of the same
 * workspace, so the machine stays connected while the person is there and the chat is where they left it. */
export function Workspace({ ui, setUi, place, onPlace, profile, endpoint, account, onOffline, customer }: {
  customer?: AccountClient
  ui: UiState; setUi: Dispatch<SetStateAction<UiState>>
  place: Place
  onPlace(place: Place): void
  profile?: ProfileRoute
  endpoint?: string
  /** The person's name or address, for the account circle. */
  account?: string
  /** The machine's wire is down. It is the first thing a client sees of a sign-in ended elsewhere, so whoever holds
   * the account asks whether its sign-in still stands. */
  onOffline?: (code?: string) => void
}) {
  const [container, setContainer] = useState(0)
  const [rowHeight, setRowHeight] = useState(0)
  const [browserSlot, setBrowserSlot] = useState<Slot>()
  const server = endpoint ?? (HOST_ENDPOINT ? DEFAULT_URL : ui.server || DEFAULT_URL)
  // The wire to the machine lives as long as the app does, whatever screen is shown: a screen is a layer over the
  // chat, never a reason to reconnect (phone 2026-09-22: coming back from the account screen refetched everything).
  // Halted while the account screen answers the plan refusal the machine read met; the wire resumes when the person
  // leaves that screen, and a refusal that still stands sends them back to it.
  const [halted, setHalted] = useState(false)
  const machine = useMachine(server, undefined, undefined, halted)
  useEffect(() => { setHalted(place === "account" && planNotice(machine.error?.code) !== undefined) }, [place, machine.error?.code])
  // Asked once an outage: at once when a standing wire closes, and after a few retries when it never opened, since a
  // sign-in that no longer stands is refused at the wire before anything else says so; the account screen is where
  // that is mended, so it is never sent away from there.
  const wasLive = useRef(false)
  // A machine the edge says is starting or queued stands on a sign-in the edge has just admitted: nothing to ask.
  useEffect(() => {
    if (machine.live) { wasLive.current = true; return }
    if (place === "account" || machine.phase !== undefined) return
    const timer = setTimeout(() => onOffline?.(machine.error?.code), wasLive.current || machine.error?.code ? 0 : 5000)
    return () => clearTimeout(timer)
  }, [machine.live, machine.phase, machine.error?.code, place, onOffline])
  const lifecycle = useContext(PresentationLifecycleContext)
  const persistent = !!(machine.identity && machine.generation)
  const scope = persistent ? machine.identity : machine.conversation ? server : undefined
  const saved = useMemo(() => scope ? new WorkspacePresentation(persistent ? new DeviceStorage(`workspace:${scope}`) : undefined, machine.generation ?? "") : undefined, [scope, persistent])
  const snapshot = usePresentationSnapshot(saved)
  useEffect(() => {
    if (!saved) return
    const remove = lifecycle?.add(saved) ?? (() => saved.close())
    void saved.load()
    return remove
  }, [saved, lifecycle])
  const dockContent = resolveDock(snapshot.dock, server, machine.data)
  const setDockContent = (content: DockContent): void => saved?.dock(content)
  const generationStore = useMemo(() => new CoalescedStore<string>(`berry.generation:${machine.identity ?? server}`, text => text ?? "", text => text), [machine.identity, server])
  const [presentation, setPresentation] = useState(0)
  useEffect(() => {
    const generation = machine.generation
    if (!generation) return
    saved?.reset(generation)
    const previous = generationStore.held()
    if (previous && previous !== generation) {
      const defaults = { ...DEFAULT_UI_STATE, server: ui.server }
      uiStore.save(defaults)
      uiStore.flush()
      setUi(defaults)
      setDockContent({ kind: "info", server })
      setPresentation(held => held + 1)
      seenBrowsers.current.clear()
      void shellOf()?.resetPresentation?.().catch(() => {})
    }
    generationStore.save(generation)
    generationStore.flush()
  }, [machine.generation, generationStore, saved])
  const seenBrowsers = useRef(new Set<string>())
  useEffect(() => {
    if (!snapshot.ready) return
    const initialized = seenBrowsers.current.size > 0
    const fresh = machine.browsers.some(browser => !seenBrowsers.current.has(`${server}/${browser.id}`))
    for (const browser of machine.browsers) seenBrowsers.current.add(`${server}/${browser.id}`)
    if (!fresh || (!initialized && snapshot.dock.kind !== "info")) return
    setDockContent({ kind: "browser", server })
    setUi(held => ({ ...held, dock: { ...held.dock, open: true } }))
  }, [server, machine.browsers, snapshot.ready])
  // A page a task made opens as its ending arrives: the person asked for the page, and its readiness is the moment
  // they want to see it (desktop 2026-09-18: a site's ending stood in the feed as a link nobody had opened). Only
  // what arrives while the person is here opens; what the feed held at its first reading was seen before.
  const seenMessages = useRef(new Set<string>())
  const primed = useRef(false)
  useEffect(() => {
    if (!snapshot.ready || machine.conversation === undefined) return
    const initialized = primed.current
    primed.current = true
    let opened: string | undefined
    for (const message of machine.conversation.messages) {
      const id = `${server}/${message.id}`
      if (seenMessages.current.has(id)) continue
      seenMessages.current.add(id)
      if (!initialized) continue
      if (message.role === "assistant" || ("source" in message && message.source === "machine")) opened = screenLinks(message).at(-1) ?? opened
    }
    if (opened === undefined) return
    // The words may spell the page short, as the window spells it; the feed's addresses complete the spelling.
    const address = opened.length === 64 ? opened : machine.conversation.addresses.filter(held => held.startsWith(opened!))
    const whole = typeof address === "string" ? address : address.length === 1 ? address[0]! : undefined
    if (whole === undefined) return
    // Only a page the machine lists opens by itself: words may misname a browser page or a file as a screen (desktop
    // 2026-09-18: a task linked the browser's page as a screen and the pane opened on a refusal).
    let cancelled = false
    void machine.screens().then(screens => { if (!cancelled && screens.some(screen => screen.address === whole && !screen.title.startsWith("Invalid screen"))) show({ kind: "screen", address: whole, server }) }).catch(() => undefined)
    return () => { cancelled = true }
  }, [server, machine.conversation, snapshot.ready])
  const narrow = container > 0 && container < NARROW_BREAKPOINT
  const dockWidth = container > 0 ? settleWidth(ui.dock.width, container) : ui.dock.width

  useEffect(() => {
    const document = documentOf()
    if (document !== undefined) document.title = place === "settings" ? "Settings · Berry" : place === "account" ? "Account · Berry" : machine.live ? "Berry" : machine.phase ? "Berry · starting" : "Berry · offline"
  }, [machine.live, machine.phase, place])

  const closeDock = useCallback(() => setUi((held) => ({ ...held, dock: { ...held.dock, open: false } })), [])
  const show = (content: DockContent): void => {
    setDockContent(content)
    setUi((held) => ({ ...held, dock: { ...held.dock, open: true } }))
  }
  /** The Berry card opens on one tap of the pill and closes on the next, the way a messenger's contact card does. */
  const toggleInfo = (): void => {
    if (ui.dock.open && dockContent.kind === "info") closeDock()
    else show({ kind: "info", server })
  }
  const [menu, setMenu] = useState(false)
  const [reportText, setReportText] = useState<string>()
  const hasAccount = PROFILE === "/profile" || endpoint !== undefined || shellOf()?.accountRequest !== undefined
  // The presence line is the whole machine state a person needs: here, thinking, starting, or reconnecting.
  const working = workStatus(machine.conversation?.messages ?? [], machine.busy)
  const recording = machine.conversation?.messages.some(message => message.recording?.status === "open") === true
  const presence = !machine.live ? (machine.phase === "queued" ? "waiting to start…" : machine.phase === "starting" ? "starting…" : "reconnecting…") : machine.control === "stop" ? "stopping…" : machine.failure && !machine.busy ? "needs attention" : working !== undefined ? working.charAt(0).toLowerCase() + working.slice(1) : recording ? "recording" : "online"
  const [viewer, setViewer] = useState<Readonly<{ entries: readonly MediaEntry[]; index: number }>>()
  // A reply that lands while the person is away reaches them as the platform's own notification.
  const markSeen = useCallback((head: string) => setUi((held) => withSeen(held, server, head)), [server, setUi])
  const openNotice = useCallback(() => { closeDock(); onPlace("chat") }, [closeDock, onPlace])
  useNotices({ machine, enabled: ui.notify, seen: ui.seen[server], onSeen: markSeen, onOpen: openNotice })
  const dockMedia = (entries: readonly MediaEntry[], index: number): void => {
    setViewer(undefined)
    setDockContent({ kind: "media", entries, index })
    setUi((held) => ({ ...held, dock: { ...held.dock, open: true } }))
  }
  // Attachments open over the chat the way a messenger shows them unless the person keeps them in the dock.
  const openMedia = (entries: readonly MediaEntry[], index: number): void => {
    if (Platform.OS === "web" && ui.mediaInDock) dockMedia(entries, index)
    else setViewer({ entries, index })
  }

  useKeydown(useCallback((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return
    if (event.key.toLowerCase() === "j" && place === "chat") {
      event.preventDefault()
      setUi((held) => ({ ...held, dock: { ...held.dock, open: !held.dock.open } }))
    }
    if (event.key === ",") {
      event.preventDefault()
      onPlace(place === "settings" ? "chat" : "settings")
    }
  }, [place, onPlace]))

  const infoOpen = ui.dock.open && dockContent.kind === "info"
  const chat = place === "chat"
  const dockOpen = chat && ui.dock.open
  const browserShown = dockOpen && dockContent.kind === "browser"
  const layerWidth = Math.min(container || dockWidth, dockWidth)
  const chrome = Platform.OS === "web" ? { dataSet: { ...(narrow ? {} : { rail: "" }), ...(dockOpen ? {} : { edge: "" }) } } : {}
  return (
    <CustomerContext.Provider value={customer}><SafeAreaView style={styles.screen}>
      {customer && reportText !== undefined && <Modal visible animationType="slide" onRequestClose={() => setReportText(undefined)}>
        <SafeAreaView style={styles.screen}><ScrollView contentContainerStyle={accountStyles.content} keyboardShouldPersistTaps="handled"><View style={accountStyles.frame}>
          <Action label="Close report" onPress={() => setReportText(undefined)} /><SupportPanel client={customer} excerpt={reportText} />
        </View></ScrollView></SafeAreaView>
      </Modal>}
      {Platform.OS === "web" && createElement("style", null, `${SHELL_CHROME_CSS}\n${PROSE_CSS}`)}
      {snapshot.error && <Pressable accessibilityRole="button" accessibilityLabel="Retry saving workspace" onPress={() => void (snapshot.ready ? saved?.flush().catch(() => {}) : saved?.load())}><Text style={{ color: color.noticeText, padding: 12 }}>{snapshot.error}</Text></Pressable>}
      <WorkspacePresentationContext.Provider value={saved}>
      <View key={presentation} style={styles.row} onLayout={(event) => { setContainer(event.nativeEvent.layout.width); setRowHeight(event.nativeEvent.layout.height) }}>
        {!narrow && <Rail place={place} onPlace={onPlace} {...(hasAccount ? { account: account ?? "" } : {})} />}
        <View style={styles.center}>
          {/* The chat stays mounted under a settings or account screen, which stands over it as a layer: leaving and
              coming back moves no scroll, redraws no prose and refetches nothing (phone 2026-09-22: the feed jumped
              and rebuilt on every return). Covered, it is out of reach of touch and of a screen reader. */}
          <View style={[styles.fill, !chat && styles.covered]} aria-hidden={!chat} pointerEvents={chat ? "auto" : "none"}>
            <ChatPane {...(customer ? { onReportProblem: setReportText } : {})} machine={machine} topInset={CONTROLS_HEIGHT} onMedia={openMedia} onSession={sessid => show({ kind: "session", sessid, server })} onRecording={id => show({ kind: "recording", id, server })} onScreen={(address) => show({ kind: "screen", address, server })} onActivity={() => { const open = machine.sessions.filter(held => held.kind === "task" && held.status !== "terminal"); show(open.length === 1 ? { kind: "session", sessid: open[0]!.sessid, server } : { kind: "info", server }) }} />
            {/* The controls float over the glass: the presence pill at the left, the call and the rest at the right. On a
                phone the open dock is a screen with a bar of its own, and the chat's controls wait under it. */}
            {chat && !(narrow && dockOpen) && <View id="berry-titlebar" style={styles.controls} {...chrome}>
              <Pressable role="button" accessibilityLabel="Conversation info" accessibilityState={{ expanded: infoOpen }} onPress={toggleInfo} style={[styles.pill, infoOpen && styles.pillOn]}>
                <View style={styles.avatar}><Text style={styles.avatarText}>B</Text></View>
                <View style={styles.words}>
                  <Text style={styles.name}>Berry</Text>
                  <Text numberOfLines={1} style={styles.presence}>{presence}</Text>
                </View>
              </Pressable>
              <View style={styles.actions}>
                <DesktopUpdates compact onOpen={() => onPlace("settings")} />
                <MediaControls callUrl={machine.callUrl} recordUrl={machine.recordUrl} requests={machine.mediaRequests} disabled={!snapshot.ready || snapshot.locked} />
                {narrow && <Pressable role="button" accessibilityLabel="Menu" onPress={() => setMenu(held => !held)} style={styles.round} hitSlop={4}>
                  <Ionicons name="ellipsis-horizontal" size={18} color={color.ink} />
                </Pressable>}
              </View>
            </View>}
          </View>
          {!chat && <View style={styles.place}>
            {/* A screen of the app: its name in the bar, and on a phone, where no rail stands, the way back to the chat. */}
            <View id="berry-titlebar" style={styles.bar} {...chrome}>
              <View style={styles.barSide}>
                {narrow && <Pressable role="button" accessibilityLabel="Back to chat" onPress={() => onPlace("chat")} style={styles.back} hitSlop={4}>
                  <Ionicons name="chevron-back" size={22} color={color.accent} />
                  <Text style={styles.backText}>Chat</Text>
                </Pressable>}
              </View>
              <Text style={styles.title} accessibilityRole="header">{place === "settings" ? "Settings" : "Account"}</Text>
              <View style={styles.barSide} />
            </View>
            {place === "settings" ? (
              <SettingsScreen
                appearance={{
                  theme: ui.theme, mediaInDock: ui.mediaInDock, notify: ui.notify,
                  onTheme: (theme) => setUi((held) => ({ ...held, theme })),
                  onMediaInDock: (mediaInDock) => setUi((held) => ({ ...held, mediaInDock })),
                  onNotify: (notify) => setUi((held) => ({ ...held, notify })),
                }}
                machine={{
                  ...(machine.generation ? { onReset: machine.reset } : {}),
                  server,
                }}
                onDone={() => onPlace("chat")}
              />
            ) : profile ? <AccountProfile client={profile.client} route={profile.route} navigate={profile.navigate} /> : <WorkspaceLoading />}
          </View>}
        </View>
        {!narrow && dockOpen && (
          <Splitter
            width={dockWidth}
            container={container}
            defaultWidth={DEFAULT_UI_STATE.dock.width}
            onWidth={(width) => setUi((held) => ({ ...held, dock: { open: true, width } }))}
            onClose={closeDock}
            label="Resize side dock"
          />
        )}
        {narrow && dockOpen && <Pressable accessibilityLabel="Dismiss side dock" style={styles.backdrop} onPress={closeDock} />}
        {dockOpen && (
          <View style={narrow ? [styles.overlay, styles.dockScreen, { width: container }] : [styles.dock, { width: dockWidth }]}>
            <AuxDock content={dockContent} machine={machine} server={server} container={container} narrow={narrow} onClose={closeDock} onContent={setDockContent} onMedia={openMedia} onBrowserSlot={setBrowserSlot} />
          </View>
        )}
      </View>
      {/* The machine's browser pages outlive the dock's tabs: see the layer. */}
      {Platform.OS === "web" && machine.browsers.length > 0 && <BrowserLayer server={server} slot={browserShown ? browserSlot : undefined}
        fallback={{ x: Math.max(0, container - layerWidth), y: 0, width: layerWidth, height: rowHeight || 600 }} />}
      </WorkspacePresentationContext.Provider>
      {/* On a phone the places of the rail stand in one menu; it closes on a tap anywhere else, and the screen stays the person's. */}
      {menu && <>
        <Pressable accessibilityLabel="Dismiss menu" style={styles.menuBackdrop} onPress={() => setMenu(false)} />
        <View style={styles.menu}>
          {hasAccount && <MenuItem icon="person-circle-outline" label="Account" onPress={() => { setMenu(false); onPlace("account") }} />}
          <MenuItem icon="settings-outline" label="Settings" onPress={() => { setMenu(false); onPlace("settings") }} />
        </View>
      </>}
      {viewer && <Viewer entries={viewer.entries} index={viewer.index} onIndex={index => setViewer({ ...viewer, index })} onClose={() => setViewer(undefined)} {...(Platform.OS === "web" && !narrow ? { onDock: () => dockMedia(viewer.entries, viewer.index) } : {})} />}
    </SafeAreaView></CustomerContext.Provider>
  )
}

const MenuItem = ({ icon, label, onPress }: Readonly<{ icon: keyof typeof Ionicons.glyphMap; label: string; onPress(): void }>) => (
  <Pressable role="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemPressed]}>
    <Ionicons name={icon} size={17} color={color.inkSecondary} />
    <Text style={styles.menuLabel}>{label}</Text>
  </Pressable>
)

const styles = themedStyles(() => ({
  screen: { flex: 1, backgroundColor: color.ground },
  row: { flex: 1, flexDirection: "row", alignItems: "stretch" },
  center: { flex: 1, minWidth: 0 },
  fill: { flex: 1, minWidth: 0 },
  covered: { opacity: 0 },
  place: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: color.ground, zIndex: 3 },
  // The pill and the buttons stand clear of the window's top edge, where the caption buttons and the frame are.
  controls: { position: "absolute", top: 0, left: 0, right: 0, height: CONTROLS_HEIGHT, paddingTop: 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, zIndex: 2 },
  pill: { flexDirection: "row", alignItems: "center", gap: 9, paddingLeft: 4, paddingRight: 14, height: 40, borderRadius: 20, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, boxShadow: `0 2px 8px ${color.shadowSoft}` },
  pillOn: { borderColor: color.accent },
  avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: color.bubbleOut, alignItems: "center", justifyContent: "center" },
  avatarText: { color: color.bubbleOutInk, fontSize: 14, fontWeight: "700" },
  words: { minWidth: 0, maxWidth: 220 },
  name: { color: color.ink, fontSize: 13, fontWeight: "700", lineHeight: 16 },
  presence: { color: color.inkMuted, fontSize: 11, lineHeight: 14 },
  actions: { flexDirection: "row", alignItems: "center", gap: 8 },
  round: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: color.fill },
  // A screen's bar stands where the chat's controls float, the same height, so the window's top reads the same everywhere.
  bar: { height: CONTROLS_HEIGHT, paddingTop: 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, backgroundColor: color.ground },
  barSide: { minWidth: 76, flexDirection: "row", alignItems: "center" },
  back: { flexDirection: "row", alignItems: "center", gap: 2, paddingVertical: 6, paddingRight: 8 },
  backText: { color: color.accent, fontSize: 15 },
  title: { color: color.ink, fontSize: 15, fontWeight: "700" },
  menuBackdrop: { ...(StyleSheet.absoluteFill as object), zIndex: 9 },
  menu: { position: "absolute", top: CONTROLS_HEIGHT, right: 12, minWidth: 220, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: 12, paddingVertical: 6, boxShadow: `0 8px 24px ${color.shadow}`, zIndex: 10 },
  menuItem: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 9 },
  menuItemPressed: { backgroundColor: color.fill },
  menuLabel: { color: color.ink, fontSize: 13 },
  dock: { backgroundColor: color.panel },
  backdrop: { ...(StyleSheet.absoluteFill as object), backgroundColor: color.scrim },
  // A phone's dock is a screen of the app on the app's ground, with no edge of a side panel.
  dockScreen: { backgroundColor: color.ground, borderLeftWidth: 0, boxShadow: "none" },
  overlay: { position: "absolute", top: 0, right: 0, bottom: 0, backgroundColor: color.panel, borderLeftWidth: 1, borderLeftColor: color.border, boxShadow: `0 8px 24px ${color.shadow}` },
}))
