import { Ionicons } from "@expo/vector-icons"
import { StatusBar } from "expo-status-bar"
import { createElement, useCallback, useEffect, useRef, useState } from "react"
import { Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native"
import { AuxDock, type DockContent } from "./src/aux-dock.tsx"
import type { MediaEntry } from "./src/attachments.tsx"
import { ChatPane } from "./src/chat-pane.tsx"
import { darkMedia, documentOf, useKeydown } from "./src/dom.ts"
import { defaultEndpoint } from "./src/endpoint.ts"
import { ModelBar } from "./src/model-bar.tsx"
import { tokensOf } from "./src/palette.ts"
import { PROSE_CSS } from "./src/prose.ts"
import { SettingsSheet } from "./src/settings-sheet.tsx"
import { shellOf } from "./src/shell.ts"
import { Splitter } from "./src/splitter-view.tsx"
import { settleWidth } from "./src/splitter.ts"
import { color, THEME_CSS } from "./src/theme.ts"
import { DEFAULT_UI_STATE, uiStore, type UiState } from "./src/ui-state.ts"
import { useMachine } from "./src/use-machine.ts"

const entryDocument = documentOf()
const DEFAULT_URL = defaultEndpoint(entryDocument?.querySelector('meta[name="berry-server"]')?.getAttribute("content"), entryDocument?.baseURI)
const PROFILE = entryDocument?.querySelector('meta[name="berry-profile"]')?.getAttribute("content")
const NARROW_BREAKPOINT = 700
const SHELL_CHROME_CSS = [
  `#berry-titlebar{-webkit-app-region:drag;app-region:drag;padding-left:env(titlebar-area-x,0px);padding-right:calc(100vw - env(titlebar-area-x,0px) - env(titlebar-area-width,100vw))}`,
  `#berry-titlebar [role="button"]{-webkit-app-region:no-drag;app-region:no-drag}`,
].join("\n")

export default function App() {
  const [ui, setUi] = useState<UiState>(() => uiStore.held())
  const [container, setContainer] = useState(0)
  const [settings, setSettings] = useState(false)
  const [dockContent, setDockContent] = useState<DockContent>({ kind: "state" })
  const server = ui.server || DEFAULT_URL
  const machine = useMachine(server)
  const seenBrowsers = useRef(new Set<string>())
  useEffect(() => {
    const fresh = machine.browsers.some(browser => !seenBrowsers.current.has(`${server}/${browser.id}`))
    for (const browser of machine.browsers) seenBrowsers.current.add(`${server}/${browser.id}`)
    if (!fresh) return
    setDockContent({ kind: "browser", server })
    setUi(held => ({ ...held, dock: { ...held.dock, open: true } }))
  }, [server, machine.browsers])
  const narrow = container > 0 && container < NARROW_BREAKPOINT
  const dockWidth = container > 0 ? settleWidth(ui.dock.width, container) : ui.dock.width

  useEffect(() => uiStore.save(ui), [ui])

  useEffect(() => {
    const document = documentOf()
    if (document === undefined) return
    if (ui.theme === "system") document.documentElement.removeAttribute("data-theme")
    else document.documentElement.setAttribute("data-theme", ui.theme)
  }, [ui.theme])

  useEffect(() => {
    const bridge = shellOf()
    if (bridge?.theme === undefined) return
    const media = darkMedia()
    const report = (): void => {
      const scheme = ui.theme === "system" ? media?.matches === true ? "dark" : "light" : ui.theme
      const palette = tokensOf(scheme)
      bridge.theme?.({ scheme, background: palette.surface, ink: palette.inkSecondary, mode: ui.theme })
    }
    report()
    if (ui.theme !== "system" || media === undefined) return
    media.addEventListener("change", report)
    return () => media.removeEventListener("change", report)
  }, [ui.theme])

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
  const openMedia = (entries: readonly MediaEntry[], index: number): void => {
    setDockContent({ kind: "media", entries, index })
    setUi((held) => ({ ...held, dock: { ...held.dock, open: true } }))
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
      {Platform.OS === "web" && createElement("style", null, `${THEME_CSS}\n${SHELL_CHROME_CSS}\n${PROSE_CSS}`)}
      <StatusBar style="auto" />
      <View id="berry-titlebar" style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.headerLead}>
            <Text style={styles.brand}>Berry</Text>
            <View style={[styles.dot, { backgroundColor: machine.live ? color.okDot : color.danger }]} />
            <View style={styles.route}>
              <Ionicons name="chatbubble-outline" size={15} color={color.accent} />
              <Text style={styles.routeText}>Chat</Text>
            </View>
          </View>
          <View style={styles.actions}>
            {PROFILE && <Pressable role="button" accessibilityLabel="Open profile" onPress={() => {
              const shell = shellOf()
              if (shell?.openProfile) void shell.openProfile()
              else if (PROFILE === "/profile") globalThis.location.assign(PROFILE)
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
          onTheme={(theme) => setUi((held) => ({ ...held, theme }))}
          onServer={(value) => setUi((held) => ({ ...held, server: value === DEFAULT_URL ? "" : value }))}
          onClose={() => setSettings(false)}
        />
      )}
      <View style={styles.row} onLayout={(event) => setContainer(event.nativeEvent.layout.width)}>
        <View style={styles.center}><ChatPane machine={machine} onMedia={openMedia} onScreen={(address) => {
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
      <ModelBar machine={machine} />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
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
})
