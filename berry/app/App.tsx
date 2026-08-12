import { StatusBar } from "expo-status-bar"
import { Ionicons } from "@expo/vector-icons"
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { KeyboardAvoidingView, Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native"

import { serverUrl } from "./src/server-url"
import { AuxDock } from "./src/aux-dock"
import type { GalleryEntry } from "./src/attachments"
import { bindDraftsLine } from "./src/drafts"
import { GraphSurface } from "./src/graph-surface"
import { HeadSurface } from "./src/head-surface"
import { Navigator } from "./src/navigator"
import {
  closePane as foldClose,
  facesOf,
  freshFaces,
  jsonOfPane,
  openBlockPane,
  openPane as foldOpen,
  paneId,
  paneOfJson,
  type Pane,
  type ScreenName,
} from "./src/panes"
import { Splitter } from "./src/splitter-view"
import { settleWidth } from "./src/splitter"
import { CODE_THEME_CSS, DOC_CSS } from "./src/markdown"
import { color, THEME_CSS } from "./src/theme"
import { SettingsSheet } from "./src/settings"
import { loadUiState, rebindLine, saveUiState, DEFAULT_UI_STATE, type UiState } from "./src/ui-state"
import { useMachineIndex } from "./src/use-machine-index"

/**
 * THE SHELL: three regions, three roles. The navigator (leading dock)
 * lists and selects — heads and screen names, never content. The
 * center holds the selected head's surface, the conversation as the
 * document. The aux dock (trailing) holds what stands BESIDE the
 * conversation: named faces (§12.4 — the dock is the standing home),
 * other heads, pinned artifacts. One rule decides every gesture: a
 * head opens in the center, content opens beside — contextual
 * content never takes the document away. The arrangement (docks,
 * widths, selection, panes) is glass-local memory, persisted through
 * ui-state.ts; the machine records none of it.
 */
/** Below this width the docks float over the center instead of
 * splitting it — the conversation always keeps the glass. */
const NARROW_BREAKPOINT = 700

export default function App() {
  const [ui, setUi] = useState<UiState>(loadUiState)
  const [container, setContainer] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const narrow = container > 0 && container < NARROW_BREAKPOINT

  useEffect(() => saveUiState(ui), [ui])

  // A pinned sky rides the root attribute; "system" removes it and the
  // media query decides (palette.ts states the resolution order).
  useEffect(() => {
    const doc = (globalThis as { document?: Document }).document
    if (doc === undefined) return
    if (ui.theme === "system") doc.documentElement.removeAttribute("data-theme")
    else doc.documentElement.setAttribute("data-theme", ui.theme)
  }, [ui.theme])

  const index = useMachineIndex(serverUrl)

  // ⌘/Ctrl+B and ⌘/Ctrl+J toggle the docks from the keyboard (web).
  useEffect(() => {
    const doc = (globalThis as { document?: Document }).document
    if (doc === undefined) return
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === "b") {
        event.preventDefault()
        setUi((prior) => ({ ...prior, nav: { ...prior.nav, open: !prior.nav.open } }))
      }
      if (key === "j") {
        event.preventDefault()
        setUi((prior) => ({ ...prior, aux: { ...prior.aux, open: !prior.aux.open } }))
      }
      if (key === ",") {
        event.preventDefault()
        setSettingsOpen((open) => !open)
      }
    }
    doc.addEventListener("keydown", onKey)
    return () => doc.removeEventListener("keydown", onKey)
  }, [])

  const panes: readonly Pane[] = useMemo(
    () => ui.panes.map(paneOfJson).filter((pane): pane is Pane => pane !== undefined),
    [ui.panes],
  )
  const paneIds = useMemo(() => new Set(panes.map(paneId)), [panes])
  // The aux dock's ONE showing pane — the same fallback the dock draws
  // with, so the navigator's fill and the dock's face never disagree.
  const activePaneId = useMemo(() => {
    const active = panes.find((pane) => paneId(pane) === ui.active) ?? panes[0]
    return active === undefined ? "" : paneId(active)
  }, [panes, ui.active])
  const openHeads = useMemo(
    () => new Set(panes.flatMap((pane) => (pane.kind === "head" ? [pane.head] : []))),
    [panes],
  )

  const arrange = useCallback((mutate: (arrangement: { panes: readonly Pane[]; active: string }) => { panes: readonly Pane[]; active: string }) => {
    setUi((prior) => {
      const held = prior.panes.map(paneOfJson).filter((pane): pane is Pane => pane !== undefined)
      const next = mutate({ panes: held, active: prior.active })
      return {
        ...prior,
        panes: next.panes.map(jsonOfPane),
        active: next.active,
        aux: { ...prior.aux, open: next.panes.length > 0 },
      }
    })
  }, [])

  const openBeside = useCallback((pane: Pane) => arrange((arrangement) => foldOpen(arrangement, pane)), [arrange])
  const closePane = useCallback((id: string) => arrange((arrangement) => foldClose(arrangement, id)), [arrange])

  // §5.13: the machine is the SSOT of what is shown — the first /heads
  // answer binds the arrangement and the drafts to its record line; a
  // DIFFERENT line later means the machine was reset, and everything
  // that references the dead line (panes, center, drafts, the faces
  // baseline) drops. The eye's own preferences stand.
  const seenFaces = useRef<ReadonlyMap<string, string> | undefined>(undefined)
  const boundLine = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (index.line === undefined) return
    if (boundLine.current !== index.line) {
      if (boundLine.current !== undefined) seenFaces.current = undefined // the fresh line's first snapshot is a new baseline
      boundLine.current = index.line
    }
    bindDraftsLine(index.line)
    setUi((prior) => rebindLine(prior, index.line as string))
  }, [index.line])

  // §12.4 + machine.md's promise, kept: SHOWING is the model's
  // deliberate act, and the glass honors it — a LIVE naming (or
  // re-naming: a revision presents again) raises the face beside the
  // conversation. The first index snapshot is the baseline: history
  // stands in the navigator and never storms the dock; the center
  // stays the conversation's.
  useEffect(() => {
    if (index.heads === undefined) return
    if (seenFaces.current === undefined) {
      seenFaces.current = facesOf(index.screens)
      return
    }
    const fresh = freshFaces(seenFaces.current, index.screens)
    seenFaces.current = facesOf(index.screens)
    for (const screen of fresh) openBeside({ kind: "name", head: screen.head, key: screen.key })
  }, [index.heads, index.screens, openBeside])

  // §10.6: the export tray's gathered roots — a selection, pure glass
  // state above the dock (a dock toggle never drops the gathering); it
  // references blocks of THIS line, so a reset machine clears it with
  // everything else that names the dead line.
  const [exportRoots, setExportRoots] = useState<readonly string[]>([])
  useEffect(() => {
    setExportRoots([])
  }, [index.line])
  const toggleExportRoot = useCallback(
    (block: string) => setExportRoots((prior) => (prior.includes(block) ? prior.filter((held) => held !== block) : [...prior, block])),
    [],
  )
  const clearExportRoots = useCallback(() => setExportRoots([]), [])

  /** A head chip's toggle: standing beside → take it down; else open beside. */
  const toggleHead = useCallback(
    (head: string) => {
      arrange((arrangement) =>
        arrangement.panes.some((pane) => pane.kind === "head" && pane.head === head)
          ? foldClose(arrangement, `head:${head}`)
          : foldOpen(arrangement, { kind: "head", head }),
      )
    },
    [arrange],
  )

  // In the narrow overlay, choosing content dismisses the navigator —
  // the drill-to-content grammar; on a wide glass the list stands.
  const selectHead = useCallback(
    (head: string) => setUi((prior) => ({ ...prior, center: head, view: "head" as const, ...(narrow ? { nav: { ...prior.nav, open: false } } : {}) })),
    [narrow],
  )
  // The record is a tool, not navigation — it lives in the header and
  // TOGGLES: once in, the same press returns to the conversation.
  const toggleGraph = useCallback(() => setUi((prior) => ({ ...prior, view: prior.view === "graph" ? ("head" as const) : ("graph" as const) })), [])
  // The record's master–detail: a row (or a parent inside the
  // inspector) opens the block's envelope beside — the ONE inspector
  // navigates in place, never a trail of digest chips.
  const openBlock = useCallback((block: string) => arrange((arrangement) => openBlockPane(arrangement, block)), [arrange])
  const openScreen = useCallback(
    (screen: ScreenName) => {
      openBeside({ kind: "name", head: screen.head, key: screen.key })
      if (narrow) setUi((prior) => ({ ...prior, nav: { ...prior.nav, open: false } }))
    },
    [narrow, openBeside],
  )
  const openName = useCallback((head: string, key: string) => openBeside({ kind: "name", head, key }), [openBeside])
  const openFileBeside = useCallback(
    (head: string, entry: GalleryEntry) => {
      if (entry.kind === "closure") return
      openBeside({ kind: "file", head, entry })
    },
    [openBeside],
  )
  const toggleFolded = useCallback(
    (section: string) =>
      setUi((prior) => ({
        ...prior,
        folded: prior.folded.includes(section) ? prior.folded.filter((held) => held !== section) : [...prior.folded, section],
      })),
    [],
  )

  const navWidth = container > 0 ? settleWidth(ui.nav.width, container) : ui.nav.width
  const auxWidth = container > 0 ? settleWidth(ui.aux.width, container) : ui.aux.width

  // One element per dock, mounted by whichever presentation (split or
  // overlay) the container width chooses.
  const navigatorPane = (
    <Navigator
      heads={index.heads}
      screens={index.screens}
      stores={index.stores}
      busyHeads={index.busyHeads}
      center={ui.center}
      view={ui.view}
      besideIds={paneIds}
      activePaneId={ui.aux.open ? activePaneId : ""}
      folded={ui.folded}
      onToggleFolded={toggleFolded}
      onSelectHead={selectHead}
      onOpenHeadBeside={toggleHead}
      onOpenScreen={openScreen}
      onOpenStoreBlock={(block) => {
        openBlock(block)
        if (narrow) setUi((prior) => ({ ...prior, nav: { ...prior.nav, open: false } }))
      }}
    />
  )
  const auxPane = (
    // Keyed by the line: a reset machine remounts the dock, so no
    // session-local echo (pane modes, an act note) outlives the line.
    <AuxDock
      key={`aux·${ui.line}`}
      serverUrl={serverUrl}
      panes={panes}
      active={ui.active}
      screens={index.screens}
      onActivate={(id) => setUi((prior) => ({ ...prior, active: id }))}
      onClose={closePane}
      onToggleHead={toggleHead}
      openHeads={openHeads}
      onOpenBeside={openFileBeside}
      onOpenName={openName}
      onOpenBlock={openBlock}
      exportRoots={exportRoots}
      onToggleExport={toggleExportRoot}
      onClearExport={clearExportRoots}
    />
  )

  return (
    <SafeAreaView style={styles.screen}>
      {/* The one root stylesheet: tokens resolve by the system
          appearance — light and dark are the same components — and the
          markdown/code typography rides it, injected once for every
          prose surface (bubbles, the document reader). */}
      {Platform.OS === "web" && createElement("style", null, `${THEME_CSS}\n${DOC_CSS}\n${CODE_THEME_CSS}`)}
      <StatusBar style="auto" />
      <View style={styles.header}>
        <View style={styles.headerInner}>
          <Pressable
            accessibilityLabel={ui.nav.open ? "hide navigator" : "show navigator"}
            onPress={() => setUi((prior) => ({ ...prior, nav: { ...prior.nav, open: !prior.nav.open } }))}
            hitSlop={8}
          >
            <Ionicons name="list-outline" size={18} color={ui.nav.open ? color.accent : color.inkSecondary} />
          </Pressable>
          <Text style={styles.titleBrand}>Berry</Text>
          <View style={styles.headerActions}>
            <Pressable accessibilityLabel={ui.view === "graph" ? "back to the conversation" : "open the record"} onPress={toggleGraph} hitSlop={8}>
              <Ionicons name="git-network-outline" size={17} color={ui.view === "graph" ? color.accent : color.inkSecondary} />
            </Pressable>
            <Pressable accessibilityLabel="open settings" onPress={() => setSettingsOpen(true)} hitSlop={8}>
              <Ionicons name="settings-outline" size={17} color={color.inkSecondary} />
            </Pressable>
            <Pressable
              accessibilityLabel={ui.aux.open ? "hide side dock" : "show side dock"}
              onPress={() => setUi((prior) => ({ ...prior, aux: { ...prior.aux, open: !prior.aux.open } }))}
              hitSlop={8}
            >
              <Ionicons name="albums-outline" size={18} color={ui.aux.open ? color.accent : color.inkSecondary} />
            </Pressable>
          </View>
        </View>
      </View>
      {settingsOpen && (
        <SettingsSheet
          theme={ui.theme}
          onTheme={(theme) => setUi((prior) => ({ ...prior, theme }))}
          serverUrl={serverUrl}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      <KeyboardAvoidingView style={styles.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.row} onLayout={(event) => setContainer(event.nativeEvent.layout.width)}>
          {!narrow && ui.nav.open && (
            <>
              <View style={[styles.navDock, { width: navWidth }]}>{navigatorPane}</View>
              <Splitter
                dock="before"
                width={navWidth}
                container={container}
                defaultWidth={DEFAULT_UI_STATE.nav.width}
                onWidth={(width) => setUi((prior) => ({ ...prior, nav: { open: true, width } }))}
                onClose={() => setUi((prior) => ({ ...prior, nav: { ...prior.nav, open: false } }))}
                label="resize navigator"
              />
            </>
          )}
          <View style={styles.center}>
            {/* Keyed by line AND head: a reset machine remounts the
                surface whole — the composer re-reads the (rebound)
                drafts, viewers and echoes die with the dead line. */}
            {ui.view === "graph" ? (
              <GraphSurface
                key={`graph·${ui.line}`}
                serverUrl={serverUrl}
                activeBlock={ui.aux.open && activePaneId.startsWith("block:") ? activePaneId.slice("block:".length) : undefined}
                onOpenBlock={openBlock}
              />
            ) : (
              <HeadSurface
                key={`${ui.line}·${ui.center}`}
                serverUrl={serverUrl}
                head={ui.center}
                onToggleHead={toggleHead}
                openHeads={openHeads}
                onOpenBeside={openFileBeside}
                onOpenName={openName}
              />
            )}
          </View>
          {!narrow && ui.aux.open && (
            <>
              <Splitter
                dock="after"
                width={auxWidth}
                container={container}
                defaultWidth={DEFAULT_UI_STATE.aux.width}
                onWidth={(width) => setUi((prior) => ({ ...prior, aux: { open: true, width } }))}
                onClose={() => setUi((prior) => ({ ...prior, aux: { ...prior.aux, open: false } }))}
                label="resize side dock"
              />
              <View style={[styles.auxDock, { width: auxWidth }]}>{auxPane}</View>
            </>
          )}
          {narrow && ui.nav.open && (
            <>
              <Pressable
                accessibilityLabel="dismiss navigator"
                style={styles.backdrop}
                onPress={() => setUi((prior) => ({ ...prior, nav: { ...prior.nav, open: false } }))}
              />
              <View style={[styles.overlay, styles.overlayLeft, { width: Math.min(340, container - 44) }]}>{navigatorPane}</View>
            </>
          )}
          {narrow && ui.aux.open && (
            <>
              <Pressable
                accessibilityLabel="dismiss side dock"
                style={styles.backdrop}
                onPress={() => setUi((prior) => ({ ...prior, aux: { ...prior.aux, open: false } }))}
              />
              <View style={[styles.overlay, styles.overlayRight, { width: Math.min(380, container - 44) }]}>{auxPane}</View>
            </>
          )}
        </View>
      </KeyboardAvoidingView>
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
  titleBrand: { fontSize: 16, fontWeight: "700", color: color.accent },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 14 },
  body: { flex: 1 },
  row: { flex: 1, flexDirection: "row", alignItems: "stretch" },
  navDock: { backgroundColor: color.panel },
  center: { flex: 1, minWidth: 0 },
  auxDock: { backgroundColor: color.panel },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: color.scrim },
  overlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    backgroundColor: color.panel,
    shadowColor: color.shadow,
    shadowOpacity: 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
  },
  overlayLeft: { left: 0, borderRightWidth: 1, borderRightColor: color.border },
  overlayRight: { right: 0, borderLeftWidth: 1, borderLeftColor: color.border },
})
