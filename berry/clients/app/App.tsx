import { StatusBar } from "expo-status-bar"
import { Ionicons } from "@expo/vector-icons"
import { createElement, useCallback, useEffect, useState } from "react"
import { Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native"

import type { AttachmentEntry } from "./src/attachments.tsx"
import { AuxDock } from "./src/aux-dock.tsx"
import { ChatPane } from "./src/chat-pane.tsx"
import { MemoryScreen } from "./src/memory-screen.tsx"
import { ModelBar } from "./src/model-bar.tsx"
import { useGlassNavigation } from "./src/navigation.ts"
import { SettingsSheet } from "./src/settings-sheet.tsx"
import { Splitter } from "./src/splitter-view.tsx"
import { settleWidth } from "./src/splitter.ts"
import { DARK, LIGHT } from "./src/palette.ts"
import { color, THEME_CSS } from "./src/theme.ts"
import { draftStore } from "./src/composer.tsx"
import { documentOf, useKeydown } from "./src/dom.ts"
import { DEFAULT_UI_STATE, backPane, forwardPane, loadUiState, rebindMachine, saveUiState, withPane, withoutPane, type PaneJson, type UiState } from "./src/ui-state.ts"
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

type BerryShellApi = Readonly<{ shell: string; theme?: (appearance: Readonly<{ scheme: "light" | "dark"; background: string; ink: string }>) => void }>
const shellOf = (): BerryShellApi | undefined => {
  const held = (globalThis as { berryShell?: BerryShellApi }).berryShell
  return held !== undefined && held.shell === "berry-desktop" ? held : undefined
}

export default function App() {
  const [ui, setUi] = useState<UiState>(loadUiState)
  const [container, setContainer] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const navigation = useGlassNavigation()
  // The context opener — a call card in the document and a frame row
  // in the stack are the same act (the debugger's step into; the shell's
  // law holds: a frame's thread never takes the document away). Tapping
  // the open frame's own key closes it.
  const openFrame = useCallback(
    (key: string, label: string) =>
      setUi((prior) => (prior.pane?.kind === "frame" && prior.pane.key === key && prior.aux.open ? withoutPane(prior) : withPane(prior, { kind: "frame", key, label }))),
    [],
  )
  const narrow = container > 0 && container < NARROW_BREAKPOINT
  const serverUrl = ui.server === "" ? DEFAULT_URL : ui.server
  const machine = useMachine(serverUrl)

  useEffect(() => saveUiState(ui), [ui])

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
    const media = (globalThis as { matchMedia?: (query: string) => MediaQueryList }).matchMedia?.("(prefers-color-scheme: dark)")
    const report = (): void => {
      const scheme = ui.theme === "system" ? (media?.matches === true ? "dark" : "light") : ui.theme
      const tokens = scheme === "dark" ? { ...LIGHT, ...DARK } : LIGHT
      held.theme?.({ scheme, background: tokens.surface, ink: tokens.inkSecondary })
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
  useEffect(() => {
    if (machineId === undefined || machineId === "" || machineId === ui.machineId) return
    if (ui.machineId !== "") draftStore.flush("")
    setUi((prior) => rebindMachine(prior, machineId))
  }, [machineId, ui.machineId])

  // ⌘/Ctrl+J toggles the dock, ⌘/Ctrl+, the settings (web); Alt+←/→ walk
  // the dock's pages — the browser's back and forward over the records.
  useKeydown(
    useCallback((event: KeyboardEvent) => {
      if (navigation.route.kind === "memory") return
      if (event.altKey && !event.metaKey && !event.ctrlKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault()
        setUi(event.key === "ArrowLeft" ? backPane : forwardPane)
        return
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === "j") {
        event.preventDefault()
        // the toggle mirrors the ✕: closing removes the content whole
        setUi((prior) => (prior.aux.open && prior.pane !== null ? withoutPane(prior) : withPane(prior, { kind: "state" })))
      }
      if (key === ",") {
        event.preventDefault()
        setSettingsOpen((open) => !open)
      }
    }, [navigation.route.kind]),
  )

  const auxWidth = container > 0 ? settleWidth(ui.aux.width, container) : ui.aux.width
  // the pane is the ARRANGEMENT (ui-state, the legacy's law): the slot's
  // content survives a reload; the fold leaves it standing for the next
  // raise
  const pane = ui.pane
  const auxOpen = ui.aux.open && pane !== null
  const stateOpen = auxOpen && pane?.kind === "state"

  const openDock = (content: PaneJson): void => setUi((prior) => withPane(prior, content))
  // the browser's two moves over the dock's pages (ui-state: the history)
  const goBack = (): void => setUi(backPane)
  const goForward = (): void => setUi(forwardPane)
  // a mouse's back/forward buttons walk the pages too (web)
  useEffect(() => {
    if (navigation.route.kind === "memory") return
    const doc = documentOf()
    if (doc === undefined) return
    const onMouse = (event: MouseEvent): void => {
      if (event.button === 3) setUi(backPane)
      else if (event.button === 4) setUi(forwardPane)
    }
    doc.addEventListener("mouseup", onMouse)
    return () => doc.removeEventListener("mouseup", onMouse)
  }, [navigation.route.kind])
  // one media opener for every projection of the chat surface:
  // different content takes the slot
  const mediaDock = (entries: readonly AttachmentEntry[], index: number): void =>
    openDock({ kind: "media", refs: entries.map((held) => ({ block: held.block, ...(held.name === "" ? {} : { name: held.name }) })), index })
  const openMemory = (address?: string): void => navigation.openMemory(address)
  const openState = (): void => {
    if (navigation.route.kind === "memory") {
      openDock({ kind: "state" })
      navigation.openChat()
      return
    }
    if (stateOpen) closeDock()
    else openDock({ kind: "state" })
  }
  const toggleDock = (): void => {
    if (navigation.route.kind === "memory") {
      if (!auxOpen) openDock({ kind: "state" })
      navigation.openChat()
      return
    }
    if (auxOpen) closeDock()
    else openDock({ kind: "state" })
  }
  // closing REMOVES the content from the view, never hides it (ui-state
  // states the law): the legacy's one-mount law served webview guests
  // this client does not host, so here silence is the ✕'s own meaning
  const closeDock = (): void => setUi(withoutPane)

  const auxPane =
    pane === null ? null : (
      <AuxDock
        content={pane}
        machine={machine}
        onClose={closeDock}
        onIndex={(index) => setUi((prior) => (prior.pane?.kind === "media" ? { ...prior, pane: { ...prior.pane, index } } : prior))}
        {...(pane?.kind === "frame" ? { view: pane.key } : {})}
        onView={openFrame}
        onSight={(process, label) => openDock({ kind: "sight", ...(process === undefined ? {} : { process }), label })}
        onFrame={openFrame}
        onMedia={mediaDock}
        onOpenMemory={openMemory}
        canBack={ui.history.back.length > 0}
        canForward={ui.history.forward.length > 0}
        onBack={goBack}
        onForward={goForward}
      />
    )

  return (
    <SafeAreaView style={styles.screen}>
      {/* The one root stylesheet: tokens resolve by the system
          appearance — light and dark are the same components. */}
      {Platform.OS === "web" && createElement("style", null, `${THEME_CSS}\n${SHELL_CHROME_CSS}`)}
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
                onPress={() => openMemory()}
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
        <MemoryScreen machine={machine} {...(navigation.route.address === undefined ? {} : { address: navigation.route.address })} onOpen={openMemory} />
      ) : (
        <>
          <View style={styles.row} onLayout={(event) => setContainer(event.nativeEvent.layout.width)}>
            <View style={styles.center}>
              {/* keyed by the line: a reset machine remounts the surface
                  whole — the composer re-reads the (cleared) draft, the
                  feed starts fresh */}
              <ChatPane key={ui.machineId} machine={machine} onDock={mediaDock} onFrame={openFrame} onOpenMemory={openMemory} />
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
