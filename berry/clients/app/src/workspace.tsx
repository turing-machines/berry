import { Ionicons } from "@expo/vector-icons"
import { createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native"
import { AuxDock } from "./aux-dock.tsx"
import type { DockContent, MediaEntry } from "./presentation-types.ts"
import { Viewer } from "./attachments.tsx"
import { ChatPane } from "./chat-pane.tsx"
import { DeviceStorage } from "./device-storage"
import { resolveDock, WorkspacePresentation } from "./workspace-presentation.ts"
import { PresentationLifecycleContext, WorkspacePresentationContext, usePresentationSnapshot } from "./presentation-context.tsx"
import { CoalescedStore } from "./coalesced-store.ts"
import { documentOf, useKeydown } from "./dom.ts"
import { defaultEndpoint } from "./endpoint.ts"
import { ModelBar } from "./model-bar.tsx"
import { PROSE_CSS } from "./prose.ts"
import { SettingsSheet } from "./settings-sheet.tsx"
import { DesktopUpdates } from "./desktop-updates.tsx"
import { shellOf } from "./shell.ts"
import { Splitter } from "./splitter-view.tsx"
import { settleWidth } from "./splitter.ts"
import { color, themedStyles } from "./theme"
import { DEFAULT_UI_STATE, uiStore, withSeen, type UiState } from "./ui-state.ts"
import { useNotices } from "./notices.ts"
import { useMachine } from "./use-machine.ts"

const entryDocument = documentOf()
const HOST_ENDPOINT = entryDocument?.querySelector('meta[name="berry-server"]')?.getAttribute("content")
const DEFAULT_URL = defaultEndpoint(HOST_ENDPOINT, entryDocument?.baseURI)
const PROFILE = entryDocument?.querySelector('meta[name="berry-profile"]')?.getAttribute("content")
const NARROW_BREAKPOINT = 700
const SHELL_CHROME_CSS = [
  `#berry-titlebar{-webkit-app-region:drag;app-region:drag;padding-left:env(titlebar-area-x,0px);padding-right:calc(100vw - env(titlebar-area-x,0px) - env(titlebar-area-width,100vw))}`,
  `#berry-titlebar [role="button"]{-webkit-app-region:no-drag;app-region:no-drag}`,
].join("\n")

export function Workspace({ ui, setUi, onProfile, endpoint }: { ui: UiState; setUi: Dispatch<SetStateAction<UiState>>; onProfile(): void; endpoint?: string }) {
  const [container, setContainer] = useState(0)
  const [settings, setSettings] = useState(false)
  const server = endpoint ?? (HOST_ENDPOINT ? DEFAULT_URL : ui.server || DEFAULT_URL)
  const machine = useMachine(server)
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
      setDockContent({ kind: "state" })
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
    if (!fresh || (!initialized && snapshot.dock.kind !== "state")) return
    setDockContent({ kind: "browser", server })
    setUi(held => ({ ...held, dock: { ...held.dock, open: true } }))
  }, [server, machine.browsers, snapshot.ready])
  const narrow = container > 0 && container < NARROW_BREAKPOINT
  const dockWidth = container > 0 ? settleWidth(ui.dock.width, container) : ui.dock.width

  useEffect(() => {
    const document = documentOf()
    if (document !== undefined) document.title = `Berry — ${machine.currentModel ?? "machine"}${machine.live ? "" : " · offline"}`
  }, [machine.currentModel, machine.live])

  const closeDock = useCallback(() => setUi((held) => ({ ...held, dock: { ...held.dock, open: false } })), [])
  const openState = (): void => {
    if (ui.dock.open && dockContent.kind === "state") closeDock()
    else {
      setDockContent({ kind: "state" })
      setUi((held) => ({ ...held, dock: { ...held.dock, open: true } }))
    }
  }
  const [viewer, setViewer] = useState<Readonly<{ entries: readonly MediaEntry[]; index: number }>>()
  // A reply that lands while the person is away reaches them as the platform's own notification.
  const markSeen = useCallback((head: string) => setUi((held) => withSeen(held, server, head)), [server, setUi])
  const openNotice = useCallback(() => { closeDock() }, [closeDock])
  useNotices({ machine, enabled: ui.notify, seen: ui.seen[server], onSeen: markSeen, onOpen: openNotice })
  const dockMedia = (entries: readonly MediaEntry[], index: number): void => {
    setViewer(undefined)
    setDockContent({ kind: "media", entries, index })
    setUi((held) => ({ ...held, dock: { ...held.dock, open: true } }))
  }
  // Attachments open over the chat the way a messenger shows them unless the person keeps them in the dock.
  const openMedia = (entries: readonly MediaEntry[], index: number): void => {
    if (ui.mediaInDock) dockMedia(entries, index)
    else setViewer({ entries, index })
  }

  useKeydown(useCallback((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return
    if (event.key.toLowerCase() === "j") {
      event.preventDefault()
      setUi((held) => ({ ...held, dock: { ...held.dock, open: !held.dock.open } }))
    }
    if (event.key === ",") {
      event.preventDefault()
      setSettings((held) => !held)
    }
  }, []))

  return (
    <SafeAreaView style={styles.screen}>
      {Platform.OS === "web" && createElement("style", null, `${SHELL_CHROME_CSS}\n${PROSE_CSS}`)}
      <View id="berry-titlebar" style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.headerLead}>
            <Text style={styles.brand}>Berry</Text>
            <View style={[styles.dot, { backgroundColor: machine.live ? color.okDot : color.danger }]} />
            {!narrow && <View style={styles.route}>
              <Ionicons name="chatbubble-outline" size={15} color={color.accent} />
              <Text style={styles.routeText}>Chat</Text>
            </View>}
          </View>
          <View style={styles.actions}>
            <DesktopUpdates compact onOpen={() => setSettings(true)} />
            {(PROFILE || endpoint) && <Pressable role="button" accessibilityLabel="Open profile" onPress={() => {
              void saved?.flush().then(() => {
                const shell = shellOf()
                if (shell?.openProfile) void shell.openProfile()
                else if (PROFILE === "/profile" || endpoint) onProfile()
              }).catch(() => {})
            }} hitSlop={8}>
              <Ionicons name="person-circle-outline" size={22} color={color.inkSecondary} />
            </Pressable>}
            <Pressable role="button" accessibilityLabel="Open screens" onPress={() => {
              setDockContent({ kind: "screens", server })
              setUi(held => ({ ...held, dock: { ...held.dock, open: true } }))
            }} hitSlop={8}>
              <Ionicons name="desktop-outline" size={18} color={color.inkSecondary} />
            </Pressable>
            <Pressable role="button" accessibilityLabel="Open browser" onPress={() => {
              setDockContent({ kind: "browser", server })
              setUi(held => ({ ...held, dock: { ...held.dock, open: true } }))
            }} hitSlop={8}>
              <Ionicons name="globe-outline" size={18} color={color.inkSecondary} />
            </Pressable>
            {!machine.busy && machine.status !== "terminal" && (
              <Pressable role="button" accessibilityLabel="Resume machine" onPress={() => void machine.resume()} hitSlop={8}>
                <Ionicons name="play-outline" size={18} color={color.inkSecondary} />
              </Pressable>
            )}
            <Pressable role="button" accessibilityLabel={ui.dock.open && dockContent.kind === "state" ? "Hide state" : "Show state"} onPress={openState} hitSlop={8}>
              <Ionicons name="options-outline" size={17} color={ui.dock.open && dockContent.kind === "state" ? color.accent : color.inkSecondary} />
            </Pressable>
            <Pressable role="button" accessibilityLabel="Open settings" onPress={() => setSettings(true)} hitSlop={8}>
              <Ionicons name="settings-outline" size={17} color={color.inkSecondary} />
            </Pressable>
            <Pressable role="button" accessibilityLabel={ui.dock.open ? "Close side dock" : "Open side dock"} onPress={() => setUi((held) => ({ ...held, dock: { ...held.dock, open: !held.dock.open } }))} hitSlop={8}>
              <Ionicons name="albums-outline" size={18} color={ui.dock.open ? color.accent : color.inkSecondary} />
            </Pressable>
          </View>
        </View>
      </View>
      {settings && (
        <SettingsSheet
          theme={ui.theme}
          server={server}
          mediaInDock={ui.mediaInDock}
          notify={ui.notify}
          onTheme={(theme) => setUi((held) => ({ ...held, theme }))}
          onMediaInDock={(mediaInDock) => setUi((held) => ({ ...held, mediaInDock }))}
          onNotify={(notify) => setUi((held) => ({ ...held, notify }))}
          {...(!HOST_ENDPOINT && !endpoint ? { onServer: (value: string) => setUi((held) => ({ ...held, server: value === DEFAULT_URL ? "" : value })) } : {})}
          onClose={() => setSettings(false)}
          {...(machine.generation ? { onReset: machine.reset } : {})}
        />
      )}
      {snapshot.error && <Pressable accessibilityRole="button" accessibilityLabel="Retry saving workspace" onPress={() => void (snapshot.ready ? saved?.flush().catch(() => {}) : saved?.load())}><Text style={{ color: color.noticeText, padding: 12 }}>{snapshot.error}</Text></Pressable>}
      <WorkspacePresentationContext.Provider value={saved}>
      <View key={presentation} style={styles.row} onLayout={(event) => setContainer(event.nativeEvent.layout.width)}>
        <View style={styles.center}><ChatPane machine={machine} onMedia={openMedia} onSession={sessid => {
          setDockContent({ kind: "session", sessid, server })
          setUi(held => ({ ...held, dock: { ...held.dock, open: true } }))
        }} onScreen={(address) => {
          setDockContent({ kind: "screen", address, server })
          setUi((held) => ({ ...held, dock: { ...held.dock, open: true } }))
        }} /></View>
        {!narrow && ui.dock.open && (
          <Splitter
            width={dockWidth}
            container={container}
            defaultWidth={DEFAULT_UI_STATE.dock.width}
            onWidth={(width) => setUi((held) => ({ ...held, dock: { open: true, width } }))}
            onClose={closeDock}
            label="Resize side dock"
          />
        )}
        {narrow && ui.dock.open && <Pressable accessibilityLabel="Dismiss side dock" style={styles.backdrop} onPress={closeDock} />}
        {ui.dock.open && (
          <View style={narrow ? [styles.overlay, { width: Math.min(380, Math.max(280, container - 44)) }] : [styles.dock, { width: dockWidth }]}>
            <AuxDock content={dockContent} machine={machine} onClose={closeDock} onContent={setDockContent} />
          </View>
        )}
      </View>
      </WorkspacePresentationContext.Provider>
      <ModelBar machine={machine} />
      {viewer && <Viewer entries={viewer.entries} index={viewer.index} onIndex={index => setViewer({ ...viewer, index })} onClose={() => setViewer(undefined)} onDock={() => dockMedia(viewer.entries, viewer.index)} />}
    </SafeAreaView>
  )
}

const styles = themedStyles(() => ({
  screen: { flex: 1, backgroundColor: color.ground },
  header: { backgroundColor: color.surface, borderBottomWidth: 1, borderBottomColor: color.border },
  headerInner: { width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  headerLead: { flexDirection: "row", alignItems: "center", gap: 10 },
  brand: { color: color.accent, fontSize: 16, fontWeight: "700" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  route: { flexDirection: "row", alignItems: "center", gap: 5, marginLeft: 4, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 7, backgroundColor: color.fill },
  routeText: { color: color.accent, fontSize: 12, fontWeight: "600" },
  actions: { flexDirection: "row", alignItems: "center", gap: 14 },
  row: { flex: 1, flexDirection: "row", alignItems: "stretch" },
  center: { flex: 1, minWidth: 0 },
  dock: { backgroundColor: color.panel },
  backdrop: { ...(StyleSheet.absoluteFill as object), backgroundColor: color.scrim },
  overlay: { position: "absolute", top: 0, right: 0, bottom: 0, backgroundColor: color.panel, borderLeftWidth: 1, borderLeftColor: color.border, boxShadow: `0 8px 24px ${color.shadow}` },
}))
