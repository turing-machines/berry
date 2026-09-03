import { StatusBar } from "expo-status-bar"
import { Ionicons } from "@expo/vector-icons"
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native"

import type { AttachmentEntry } from "./src/entry.ts"
import { faceOf as faceOfBlock } from "./src/entry.ts"
import { FaceContext, type FaceDoors } from "./src/face-context.ts"
import { AuxDock } from "./src/aux-dock.tsx"
import { ChatPane } from "./src/chat-pane.tsx"
import { MemoryScreen } from "./src/memory-screen.tsx"
import { ModelBar } from "./src/model-bar.tsx"
import { useGlassNavigation } from "./src/navigation.ts"
import { SettingsSheet } from "./src/settings-sheet.tsx"
import { Splitter } from "./src/splitter-view.tsx"
import { settleWidth } from "./src/splitter.ts"
import { tokensOf } from "./src/palette.ts"
import { PROSE_CSS } from "./src/prose.ts"
import { color, THEME_CSS } from "./src/theme.ts"
import { draftStore } from "./src/composer.tsx"
import { darkMedia, documentOf, useKeydown } from "./src/dom.ts"
import { foldSurfaces, surfaceKey } from "./src/feed.ts"
import { shellOf } from "./src/shell.ts"
import { DEFAULT_UI_STATE, activateTab, closeTab, foldDock, openTab, rebindMachine, retireViews, stepTab, unfoldDock, withActiveTab, type PaneJson, type UiState, uiStore } from "./src/ui-state.ts"
import { useMachine } from "./src/use-machine.ts"

/**
 * THE SHELL, the legacy's three-region law scaled to one machine: the
 * center holds the conversation as the document; the aux dock
 * (trailing) holds what stands BESIDE it — a file, the registers —
 * and different content takes the slot. One rule decides every
 * tool call: contextual content never takes the document away. The
 * arrangement (dock, width, theme) is client-local memory (ui-state);
 * the machine records none of it. The client header IS the window's
 * drag handle once the desktop shell hides the native title bar.
 */
/** Below this width the dock floats over the center instead of
 * splitting it — the conversation always keeps the client. */
const NARROW_BREAKPOINT = 700

/** Desktop-shell chrome (web-only CSS, inert in a plain browser): the
 * client header IS the window's drag handle, its controls opt back out,
 * and the WCO env() variables pad the header out from under the native
 * caption buttons (their fallbacks resolve to zero anywhere else). */
const SHELL_CHROME_CSS = [
  `#berry-titlebar{-webkit-app-region:drag;app-region:drag;padding-left:env(titlebar-area-x,0px);padding-right:calc(100vw - env(titlebar-area-x,0px) - env(titlebar-area-width,100vw))}`,
  `#berry-titlebar [role="button"]{-webkit-app-region:no-drag;app-region:no-drag}`,
].join("\n")

const DEFAULT_URL = "http://localhost:8787" // native clients edit this to the server's LAN address

/** Reveal the dock: unfold what stands, else open the register file. */
const reveal = (prior: UiState): UiState => (prior.tabs.length > 0 ? unfoldDock(prior) : openTab(prior, { kind: "state" }))

export default function App() {
  const [ui, setUi] = useState<UiState>(() => uiStore.held())
  const [container, setContainer] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const navigation = useGlassNavigation()
  // The context opener — a call card in the document and a frame row
  // in the stack are the same act (the debugger's step into; the shell's
  // law holds: a frame's thread never takes the document away). Tapping
  // the standing frame's own key closes its tab.
  const openFrame = useCallback(
    (key: string, label: string) =>
      setUi((prior) => {
        const standing = prior.tabs[prior.active]
        return prior.aux.open && standing?.kind === "frame" && standing.key === key
          ? closeTab(prior, prior.active)
          : openTab(prior, { kind: "frame", key, label })
      }),
    [],
  )
  const narrow = container > 0 && container < NARROW_BREAKPOINT
  const serverUrl = ui.server === "" ? DEFAULT_URL : ui.server
  const machine = useMachine(serverUrl)

  useEffect(() => uiStore.save(ui), [ui])

  // A pinned color scheme rides the root attribute; "system" removes it and the
  // media query decides (palette.ts states the resolution order).
  useEffect(() => {
    const doc = documentOf()
    if (doc === undefined) return
    if (ui.theme === "system") doc.documentElement.removeAttribute("data-theme")
    else doc.documentElement.setAttribute("data-theme", ui.theme)
  }, [ui.theme])

  // The shell's native chrome follows the SAME resolution as the page:
  // the client HANDS the resolved appearance (scheme + chrome colors
  // from the one palette) through the seam whenever either changes; the
  // shell paints verbatim and never learns the design system.
  useEffect(() => {
    const held = shellOf()
    if (held?.theme === undefined) return
    const media = darkMedia()
    const report = (): void => {
      const scheme = ui.theme === "system" ? (media?.matches === true ? "dark" : "light") : ui.theme
      const tokens = tokensOf(scheme)
      // mode rides beside the resolved colors: the shell pins Chromium's
      // themeSource to the CHOICE, so under "system" the OS stays the
      // authority and every browser guest's prefers-color-scheme follows
      held.theme?.({ scheme, background: tokens.surface, ink: tokens.inkSecondary, mode: ui.theme })
    }
    report()
    if (ui.theme !== "system" || media === undefined) return
    media.addEventListener("change", report)
    return () => media.removeEventListener("change", report)
  }, [ui.theme])

  // the window's own header tells the same truth as the client
  useEffect(() => {
    const doc = documentOf()
    if (doc === undefined) return
    doc.title = `Berry${navigation.route.kind === "memory" ? " Memory" : ""} — ${machine.currentModel}${machine.live ? "" : " · offline"}`
  }, [machine.currentModel, machine.live, navigation.route.kind])

  // §5.13: the page BINDS the arrangement to its record line — a
  // different line means the machine was reset, and everything that
  // references the dead line drops (the pane, the draft); the eye's own
  // preferences stand
  const machineId = machine.page?.machineId
  const epoch = machine.page?.epoch
  useEffect(() => {
    if (machineId === undefined || machineId === "" || epoch === undefined || epoch === "" || (machineId === ui.machineId && epoch === ui.epoch)) return
    if (ui.machineId !== "") draftStore.flush("")
    setUi((prior) => rebindMachine(prior, machineId, epoch))
  }, [epoch, machineId, ui.epoch, ui.machineId])

  // THE RAISE LAW (the legacy's): a naming raises the dock once per
  // declaration — on boot the standing names do not storm the dock, and
  // the eye never fights a user who closed the pane: only a CHANGED
  // declaration raises again. A takedown never raises. The baseline is
  // per record line, so a rebound machine starts fresh.
  const surfaces = useMemo(() => (machine.page === undefined ? [] : foldSurfaces(machine.page)), [machine.page])
  const raised = useRef<Readonly<{ line: string; seen: ReadonlyMap<string, string> }> | undefined>(undefined)
  useEffect(() => {
    if (machine.page === undefined) return
    const line = machine.page.machineId
    const now = new Map<string, string>([
      ...surfaces.map((held) => [surfaceKey(held.context, held.name), `${held.output}#${held.slot}`] as const),
      // a live view raises once per published route kind — `raise` is a
      // request, not a command: the eye never fights a user who closed
      // the tab until the process changes its face (a republished route has
      // the same process identity and therefore does not fight that choice)
      ...machine.page.views.map((held) => [`view ${held.process}`, held.kind] as const),
    ])
    const prior = raised.current
    raised.current = { line, seen: now }
    // THE DEATH CLOSES THE TAB — on every page, the boot's restored tabs
    // included: a view the page no longer lists has no window to keep
    const live = machine.page.views.map((held) => held.process)
    setUi((state) => retireViews(state, live))
    if (prior === undefined || prior.line !== line) return
    for (const held of surfaces) {
      if (held.face === undefined) continue
      const key = surfaceKey(held.context, held.name)
      if (prior.seen.get(key) === now.get(key)) continue
      setUi((state) => openTab(state, { kind: "surface", context: held.context, name: held.name }))
    }
    for (const held of machine.page.views) {
      if (!held.raise || prior.seen.get(`view ${held.process}`) === held.kind) continue
      setUi((state) => openTab(state, { kind: "view", process: held.process, title: held.title }))
    }
  }, [surfaces, machine.page])

  // ⌘/Ctrl+J toggles the dock (the tabs stand through a fold), ⌘/Ctrl+,
  // the settings (web); Alt+←/→ step the dock's standing tab.
  useKeydown(
    useCallback((event: KeyboardEvent) => {
      if (navigation.route.kind === "memory") return
      if (event.altKey && !event.metaKey && !event.ctrlKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault()
        setUi((prior) => stepTab(prior, event.key === "ArrowLeft" ? -1 : 1))
        return
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === "j") {
        event.preventDefault()
        setUi((prior) => (prior.aux.open && prior.tabs.length > 0 ? foldDock(prior) : reveal(prior)))
      }
      if (key === ",") {
        event.preventDefault()
        setSettingsOpen((open) => !open)
      }
    }, [navigation.route.kind]),
  )

  const auxWidth = container > 0 ? settleWidth(ui.aux.width, container) : ui.aux.width
  // the tabs are the ARRANGEMENT (ui-state, the legacy's law): every
  // opened content survives a reload and a fold; the standing tab is the
  // one the dock shows
  const pane = ui.tabs[ui.active]
  const auxOpen = ui.aux.open && pane !== undefined
  const stateOpen = auxOpen && pane?.kind === "state"

  const openDock = (content: PaneJson): void => setUi((prior) => openTab(prior, content))
  // a mouse's back/forward buttons step the tabs too (web)
  useEffect(() => {
    if (navigation.route.kind === "memory") return
    const doc = documentOf()
    if (doc === undefined) return
    const onMouse = (event: MouseEvent): void => {
      if (event.button === 3) setUi((prior) => stepTab(prior, -1))
      else if (event.button === 4) setUi((prior) => stepTab(prior, 1))
    }
    doc.addEventListener("mouseup", onMouse)
    return () => doc.removeEventListener("mouseup", onMouse)
  }, [navigation.route.kind])
  // one media opener for every projection of the chat surface:
  // different content takes the slot
  const mediaDock = (entries: readonly AttachmentEntry[], index: number): void =>
    openDock({ kind: "media", refs: entries.map((held) => ({ block: held.block, ...(held.name === "" ? {} : { name: held.name }) })), index })
  // THE ONE OPENER OF AN ADDRESS (§13, the address face): the value's own
  // reader by kind — a presented face's surface tab, a media or document
  // reader, the state panel for a declaration, the frame pane for a frame
  // entry — and the memory screen for everything the feed already shows
  // in place. An address the page has not served is read first; one the
  // record does not hold opens the memory screen, which says so.
  const roads = useMemo(() => ({ payload: machine.api.payloadUrl, bundle: machine.api.bundleUrl }), [machine.api])
  const faceOf = useCallback((address: string) => faceOfBlock(address, machine.blockOf(address), machine.names[address], roads), [machine.blockOf, machine.names, roads])
  const openAddress = useCallback((address: string): void => {
    const dispatch = (block: ReturnType<typeof machine.blockOf>): void => {
      const face = faceOfBlock(address, block, machine.names[address], roads)
      if (face.entry !== undefined) {
        const surface = machine.page === undefined ? undefined : foldSurfaces(machine.page).find((held) => held.face === address)
        if (surface !== undefined) openDock({ kind: "surface", context: surface.context, name: surface.name })
        else mediaDock([face.entry], 0)
        return
      }
      if (face.kind === "declaration") openDock({ kind: "state" })
      else if (face.kind === "frame") openFrame(address, face.name)
      else navigation.openMemory(address)
    }
    const held = machine.blockOf(address)
    if (held !== undefined) dispatch(held)
    else void machine.resolve(address).then(dispatch)
  }, [machine.blockOf, machine.resolve, machine.names, machine.page, roads, openFrame, navigation.openMemory])
  const faces = useMemo<FaceDoors>(() => ({ faceOf, open: openAddress, inspect: navigation.openMemory, resolve: (address) => void machine.resolve(address) }), [faceOf, openAddress, navigation.openMemory, machine.resolve])
  const openState = (): void => {
    if (navigation.route.kind === "memory") {
      openDock({ kind: "state" })
      navigation.openChat()
      return
    }
    if (stateOpen) setUi((prior) => closeTab(prior, prior.active))
    else openDock({ kind: "state" })
  }
  const toggleDock = (): void => {
    if (navigation.route.kind === "memory") {
      if (!auxOpen) setUi((prior) => (reveal(prior)))
      navigation.openChat()
      return
    }
    if (auxOpen) closeDock()
    else setUi((prior) => (reveal(prior)))
  }
  // the dock's ✕ FOLDS the arrangement away — the content unmounts whole
  // (nothing hidden stays alive), the tabs remain and reopening shows
  // them; a tab's own ✕ removes exactly that content
  const closeDock = (): void => setUi(foldDock)

  const auxPane =
    pane === undefined ? null : (
      <AuxDock
        content={pane}
        tabs={ui.tabs}
        active={ui.active}
        machine={machine}
        onClose={closeDock}
        onTab={(at) => setUi((prior) => activateTab(prior, at))}
        onCloseTab={(at) => setUi((prior) => closeTab(prior, at))}
        onIndex={(index) => setUi((prior) => withActiveTab(prior, (held) => (held.kind === "media" ? { ...held, index } : held)))}
        {...(pane.kind === "frame" ? { view: pane.key } : {})}
        onView={openFrame}
        onSight={(process, label) => openDock({ kind: "sight", ...(process === undefined ? {} : { process }), label })}
        onFrame={openFrame}
        onMedia={mediaDock}
        onOpenMemory={openAddress}
      />
    )

  return (
    <FaceContext.Provider value={faces}>
    <SafeAreaView style={styles.screen}>
      {/* The one root stylesheet: tokens resolve by the system
          appearance — light and dark are the same components. */}
      {Platform.OS === "web" && createElement("style", null, `${THEME_CSS}\n${SHELL_CHROME_CSS}\n${PROSE_CSS}`)}
      <StatusBar style="auto" />
      <View id="berry-titlebar" style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.headerLead}>
            <Text style={styles.titleBrand}>Berry</Text>
            <View style={[styles.dot, { backgroundColor: machine.live ? color.okDot : color.danger }]} />
            <View style={styles.routes}>
              <Pressable
                role="button"
                accessibilityLabel="open chat"
                accessibilityState={{ selected: navigation.route.kind === "chat" }}
                style={[styles.route, navigation.route.kind === "chat" && styles.routeActive]}
                onPress={navigation.openChat}
              >
                <Ionicons name="chatbubble-outline" size={15} color={navigation.route.kind === "chat" ? color.accent : color.inkSecondary} />
                <Text style={[styles.routeText, navigation.route.kind === "chat" && styles.routeTextActive]}>Chat</Text>
              </Pressable>
              <Pressable
                role="button"
                accessibilityLabel="open memory"
                accessibilityState={{ selected: navigation.route.kind === "memory" }}
                style={[styles.route, navigation.route.kind === "memory" && styles.routeActive]}
                onPress={() => navigation.openMemory()}
              >
                <Ionicons name="git-network-outline" size={16} color={navigation.route.kind === "memory" ? color.accent : color.inkSecondary} />
                <Text style={[styles.routeText, navigation.route.kind === "memory" && styles.routeTextActive]}>Memory</Text>
              </Pressable>
            </View>
          </View>
          <View style={styles.headerActions}>
            <Pressable
              role="button"
              accessibilityLabel={stateOpen ? "hide the registers" : "show the registers"}
              onPress={openState}
              hitSlop={8}
            >
              <Ionicons name="options-outline" size={17} color={stateOpen ? color.accent : color.inkSecondary} />
            </Pressable>
            <Pressable role="button" accessibilityLabel="open settings" onPress={() => setSettingsOpen(true)} hitSlop={8}>
              <Ionicons name="settings-outline" size={17} color={color.inkSecondary} />
            </Pressable>
            <Pressable
              role="button"
              accessibilityLabel={auxOpen ? "close side dock" : "show side dock"}
              onPress={toggleDock}
              hitSlop={8}
            >
              <Ionicons name="albums-outline" size={18} color={auxOpen ? color.accent : color.inkSecondary} />
            </Pressable>
          </View>
        </View>
      </View>
      {settingsOpen && (
        <SettingsSheet
          theme={ui.theme}
          onTheme={(theme) => setUi((prior) => ({ ...prior, theme }))}
          serverUrl={serverUrl}
          onServerUrl={(url) => setUi((prior) => ({ ...prior, server: url === DEFAULT_URL ? "" : url }))}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {navigation.route.kind === "memory" ? (
        <MemoryScreen machine={machine} {...(navigation.route.address === undefined ? {} : { address: navigation.route.address })} onOpen={navigation.openMemory} />
      ) : (
        <>
          <View style={styles.row} onLayout={(event) => setContainer(event.nativeEvent.layout.width)}>
            <View style={styles.center}>
              {/* keyed by the line: a reset machine remounts the surface
                  whole — the composer re-reads the (cleared) draft, the
                  feed starts fresh */}
              <ChatPane key={ui.machineId} machine={machine} onDock={mediaDock} onFrame={openFrame} onOpenMemory={openAddress} />
            </View>
            {!narrow && auxOpen && (
              <Splitter
                width={auxWidth}
                container={container}
                defaultWidth={DEFAULT_UI_STATE.aux.width}
                onWidth={(width) => setUi((prior) => ({ ...prior, aux: { open: true, width } }))}
                onClose={closeDock}
                label="resize side dock"
              />
            )}
            {narrow && auxOpen && <Pressable accessibilityLabel="dismiss side dock" style={styles.backdrop} onPress={closeDock} />}
            {auxOpen && (
              <View style={narrow ? [styles.overlay, styles.overlayRight, { width: Math.min(380, container - 44) }] : [styles.auxDock, { width: auxWidth }]}>
                {auxPane}
              </View>
            )}
          </View>
          <ModelBar machine={machine} />
        </>
      )}
    </SafeAreaView>
    </FaceContext.Provider>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.ground },
  header: { backgroundColor: color.surface, borderBottomWidth: 1, borderBottomColor: color.border },
  headerInner: {
    width: "100%",
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  headerLead: { flexDirection: "row", alignItems: "center", gap: 10 },
  titleBrand: { fontSize: 16, fontWeight: "700", color: color.accent },
  dot: { width: 8, height: 8, borderRadius: 4 },
  routes: { flexDirection: "row", alignItems: "center", gap: 2, marginLeft: 4, padding: 2, borderRadius: 9, backgroundColor: color.fill },
  route: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 7 },
  routeActive: { backgroundColor: color.surface },
  routeText: { color: color.inkSecondary, fontSize: 12, fontWeight: "500" },
  routeTextActive: { color: color.accent, fontWeight: "600" },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 14 },
  row: { flex: 1, flexDirection: "row", alignItems: "stretch" },
  center: { flex: 1, minWidth: 0 },
  auxDock: { backgroundColor: color.panel },
  backdrop: { ...(StyleSheet.absoluteFill as object), backgroundColor: color.scrim },
  overlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    backgroundColor: color.panel,
    boxShadow: `0 8px 24px ${color.shadow}`,
  },
  overlayRight: { right: 0, borderLeftWidth: 1, borderLeftColor: color.border },
})
