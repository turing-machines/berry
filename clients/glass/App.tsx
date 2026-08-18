import { StatusBar } from "expo-status-bar"
import { Ionicons } from "@expo/vector-icons"
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { KeyboardAvoidingView, Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native"

import { serverUrl } from "../packages/protocol/server-url"
import { BerryApi } from "../packages/protocol/api"
import { shellOf } from "../packages/shell-api/shell-api"
import { AuxDock } from "./src/aux-dock"
import { CallPanel } from "./src/call-strip"
import { birthKeyOf, callRunOf } from "./src/call-run"
import { streamSupported } from "./src/stream-client"
import type { GalleryEntry } from "./src/entry"
import { bindDraftsLine } from "./src/drafts"
import { GraphSurface } from "./src/graph-surface"
import { HeadPane } from "./src/head-pane"
import { Navigator } from "./src/navigator"
import {
  closePane as foldClose,
  dockOpenAfter,
  facesOf,
  freshFaces,
  freshViews,
  jsonOfPane,
  openBlockPane,
  openPane as foldOpen,
  paneId,
  paneOfJson,
  viewsSeen,
  type DockAct,
  type Pane,
  type SurfaceName,
} from "./src/panes"
import { ModelBar } from "./src/model-bar"
import { Splitter } from "./src/splitter-view"
import { settleWidth } from "./src/splitter"
import { CODE_THEME_CSS, DOC_CSS } from "./src/markdown"
import { color, THEME_CSS } from "../packages/ui/theme"
import { DARK, LIGHT } from "../packages/ui/palette"
import { SettingsSheet } from "./src/settings"
import { loadUiState, rebindLine, saveUiState, DEFAULT_UI_STATE, type UiState } from "./src/ui-state"
import { useMachineIndex } from "./src/use-machine-index"

/**
 * THE SHELL: three regions, three roles. The navigator (leading dock)
 * lists and selects — heads and surface names, never content. The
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

/** Desktop-shell chrome (web-only CSS, inert in a plain browser): the
 * glass header IS the window's drag handle once the shell hides the
 * native title bar, its controls opt back out, and the WCO env()
 * variables pad the header out from under the native caption buttons
 * (their fallbacks resolve the padding to zero anywhere else). */
const SHELL_CHROME_CSS = [
  `#berry-titlebar{-webkit-app-region:drag;app-region:drag;padding-left:env(titlebar-area-x,0px);padding-right:calc(100vw - env(titlebar-area-x,0px) - env(titlebar-area-width,100vw))}`,
  `#berry-titlebar [role="button"]{-webkit-app-region:no-drag;app-region:no-drag}`,
  // Pane overlays need no WCO padding: they LIVE IN THE WORK AREA (an
  // absolute fill inside a pane, below the shell header), so the native
  // caption buttons can never cover their controls — a full-window
  // Modal once put the viewer's close button exactly beneath them. The
  // settings sheet is the one full-window Modal left; its card stays
  // centered, clear of the caption strip.
].join("\n")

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

  // The shell's native chrome follows the SAME resolution as the page:
  // the pinned sky, or the system's while "system" stands — the glass
  // HANDS the resolved appearance (scheme + chrome colors from the one
  // palette) through the seam whenever either changes; the shell
  // paints verbatim and never learns the design system.
  useEffect(() => {
    const shell = shellOf()
    if (shell?.theme === undefined) return
    const media = (globalThis as { matchMedia?: (query: string) => MediaQueryList }).matchMedia?.("(prefers-color-scheme: dark)")
    const report = (): void => {
      const scheme = ui.theme === "system" ? (media?.matches === true ? "dark" : "light") : ui.theme
      const sky = scheme === "dark" ? { ...LIGHT, ...DARK } : LIGHT
      shell.theme?.({ scheme, background: sky.surface, ink: sky.inkSecondary })
    }
    report()
    if (ui.theme !== "system" || media === undefined) return
    media.addEventListener("change", report)
    return () => media.removeEventListener("change", report)
  }, [ui.theme])

  const index = useMachineIndex(serverUrl)

  // THE CALL — an APPLICATION assembly at the SHELL (docs/LIVE.md §4):
  // ONE floating panel over the center, mounted HERE so navigating
  // between heads never remounts the media path (a per-head panel once
  // dropped the live attach the moment the user opened the call head
  // itself — the center remount detached the wire mid-word, then the
  // fresh instance rang at the very line its user was holding).
  // `dialing` marks the user's OWN ask — their dial auto-answers;
  // `dismissed` holds hung-up lines until the machine ends them.
  const api = useMemo(() => new BerryApi(serverUrl), [])
  const [dialing, setDialing] = useState(false)
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
  // The seed's call spec `run/call` is ordinary trajectory-local map
  // content — a stored POST /run body. Machine/MMI know neither the key
  // nor the shape. Omitting it from the seed removes the affordance.
  const center = ui.center
  const callRun = useMemo(() => callRunOf(index.maps.get(center) ?? []), [index.maps, center])
  // The line's HOME: the head the call was dialed from. When the line
  // ends — the user's own hang-up or the machine's — a center showing
  // the dead line returns home (a killed head's feed once stood in the
  // center until the user navigated away by hand).
  const [callHome, setCallHome] = useState<Readonly<{ line: string; home: string }>>()
  const callStreams = useMemo(() => index.streams.filter((entry) => !dismissed.has(entry.url)), [index.streams, dismissed])
  useEffect(() => {
    // Lines the machine ended leave the dismissal set; a machine with
    // no line at all also clears the dialing latch.
    if (index.streams.length === 0) {
      setDialing(false)
      if (dismissed.size > 0) setDismissed(new Set())
      return
    }
    const standing = new Set(index.streams.map((entry) => entry.url))
    if ([...dismissed].some((url) => !standing.has(url))) setDismissed(new Set([...dismissed].filter((url) => standing.has(url))))
  }, [index.streams, dismissed])
  // THE DETERMINISTIC DIAL (docs/LIVE.md): the run door births the
  // line in one POST — the same branch machinery sys_run rides, zero
  // model passes; the center head spawns. The standing prompt is a
  // BLOCK of the boot image — the recipe names its ADDRESS through the
  // door's one value reader and Glass carries no prompt or opening text
  // of its own. The ModelRef is composition's connected live hardware;
  // the born Head records that selection through ordinary model/config.
  const liveModel = index.liveModel
  const dial = useCallback(() => {
    if (liveModel === undefined || callRun === undefined || dialing) return
    setDialing(true)
    // The line's language (BCP-47): the machine's own pin
    // (BERRY_LIVE_LANGUAGE) outranks the shell locale — an Electron
    // shell answers en-US whatever the caller speaks, and unpinned ASR
    // drifted one Russian call through Japanese and Portuguese.
    const language = liveModel.language ?? shellOf()?.locale ?? (globalThis as { navigator?: { language?: string } }).navigator?.language
    void api
      .run(center, {
        ...callRun,
        // THE BIRTH IS A MAP: the dial appends the live selection as
        // one more birth entry, replacing any spec-carried config —
        // the door binds each name once.
        map: [
          ...(callRun.map ?? []).filter((held) => birthKeyOf(held) !== "model/config"),
          {
            key: "model/config",
            value: {
              model: { provider: liveModel.provider, model: liveModel.model },
              ...(language === undefined || language === "" ? {} : { params: { language } }),
            },
          },
        ],
      })
      .then((born) => setCallHome({ line: born.head, home: center }))
      .catch(() => setDialing(false))
  }, [api, liveModel, callRun, center, dialing])
  // THE DETERMINISTIC HANG-UP: the close door ends the line in one
  // POST — the one close mechanism, the closure delivered to the
  // caller; every glass drops the ring the moment the door withdraws.
  const hangUp = useCallback(
    (liveHead: string) => {
      setDialing(false)
      const hung = index.streams.find((entry) => entry.head === liveHead)
      if (hung !== undefined) setDismissed((prior) => new Set([...prior, hung.url]))
      void api.close(liveHead).catch(() => {
        // A refused close is not a closed line. Re-expose its standing
        // stream instead of keeping a glass-local dismissal that can
        // hide a live Head forever after a network or lifecycle fault.
        if (hung !== undefined) setDismissed((prior) => new Set([...prior].filter((url) => url !== hung.url)))
      })
      // The hang-up LEAVES the dead line's feed: a center showing the
      // line returns to the head the call was dialed from.
      setUi((prior) =>
        prior.center === liveHead ? { ...prior, center: callHome?.line === liveHead ? callHome.home : "main", view: "head" as const } : prior,
      )
      setCallHome(undefined)
    },
    [api, index.streams, callHome],
  )
  // The machine's own ending returns home the same way: the line's
  // head closed (the agent said goodbye, another glass hung up) while
  // the center still showed it.
  useEffect(() => {
    if (callHome === undefined || index.heads === undefined) return
    const row = index.heads.find((entry) => entry.name === callHome.line)
    if (row === undefined || row.status === "closed") {
      setUi((prior) => (prior.center === callHome.line ? { ...prior, center: callHome.home, view: "head" as const } : prior))
      setCallHome(undefined)
    }
  }, [index.heads, callHome])
  const callable = liveModel !== undefined && callRun !== undefined && !dialing && callStreams.length === 0 && streamSupported()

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
  // The aux dock's ONE showing pane, resolved HERE alone and handed to
  // the dock — one fallback, agreement by construction (a parallel
  // respelling in the dock once had to match this line by luck).
  const activePaneId = useMemo(() => {
    const active = panes.find((pane) => paneId(pane) === ui.active) ?? panes[0]
    return active === undefined ? "" : paneId(active)
  }, [panes, ui.active])
  const openHeads = useMemo(
    () => new Set(panes.flatMap((pane) => (pane.kind === "head" ? [pane.head] : []))),
    [panes],
  )

  // Every arrangement change names its ACT: a raise shows the dock, a
  // fold leaves its visibility to the eye (dockOpenAfter — panes.ts).
  // An identity pass returns the prior state whole, so the index beat
  // can neither re-open a closed dock nor churn the arrangement.
  const arrange = useCallback((act: DockAct, mutate: (arrangement: { panes: readonly Pane[]; active: string }) => { panes: readonly Pane[]; active: string }) => {
    setUi((prior) => {
      const held = prior.panes.map(paneOfJson).filter((pane): pane is Pane => pane !== undefined)
      const next = mutate({ panes: held, active: prior.active })
      const open = dockOpenAfter(act, next.panes.length, prior.aux.open)
      if (next.panes === held && next.active === prior.active && open === prior.aux.open) return prior
      return {
        ...prior,
        panes: next.panes.map(jsonOfPane),
        active: next.active,
        aux: { ...prior.aux, open },
      }
    })
  }, [])

  const openBeside = useCallback((pane: Pane) => arrange("raise", (arrangement) => foldOpen(arrangement, pane)), [arrange])
  const closePane = useCallback((id: string) => arrange("fold", (arrangement) => foldClose(arrangement, id)), [arrange])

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
      seenFaces.current = facesOf(index.surfaces)
      return
    }
    const fresh = freshFaces(seenFaces.current, index.surfaces)
    seenFaces.current = facesOf(index.surfaces)
    for (const surface of fresh) openBeside({ kind: "name", head: surface.head, key: surface.key })
  }, [index.heads, index.surfaces, openBeside])

  // §11.17: a published live view with `raise` opens beside ONCE per
  // published address — a user who closes it is not fought until the
  // process republishes a different address; and DEATH DISCONNECTS:
  // a pane whose process no longer publishes folds through the same
  // arrangement law as an explicit close.
  const seenViews = useRef<ReadonlyMap<string, string> | undefined>(undefined)
  useEffect(() => {
    if (index.heads === undefined) return
    if (seenViews.current === undefined) {
      seenViews.current = viewsSeen(index.views)
      return
    }
    const fresh = freshViews(seenViews.current, index.views)
    seenViews.current = viewsSeen(index.views)
    for (const view of fresh) openBeside({ kind: "live-view", process: view.process })
    const live = new Set(index.views.map((view) => view.process))
    arrange("fold", (arrangement) =>
      arrangement.panes
        .filter((pane) => pane.kind === "live-view" && !live.has(pane.process))
        .reduce((folded, pane) => foldClose(folded, paneId(pane)), arrangement),
    )
  }, [index.heads, index.views, openBeside, arrange])

  // §10.6: the export tray's gathered roots — glass state above the
  // dock (a dock toggle never drops the gathering), persisted with the
  // arrangement so a reload keeps the selection; it references blocks
  // of THIS line, so rebindLine drops it with everything else that
  // names a dead line.
  const exportRoots = ui.exportRoots
  const toggleExportRoot = useCallback(
    (block: string) =>
      setUi((prior) => ({
        ...prior,
        exportRoots: prior.exportRoots.includes(block) ? prior.exportRoots.filter((held) => held !== block) : [...prior.exportRoots, block],
      })),
    [],
  )
  const clearExportRoots = useCallback(() => setUi((prior) => ({ ...prior, exportRoots: [] })), [])

  /** A head chip's toggle: standing beside → take it down; else open beside. */
  const toggleHead = useCallback(
    (head: string) => {
      const standing = openHeads.has(head)
      arrange(standing ? "fold" : "raise", (arrangement) =>
        standing ? foldClose(arrangement, `head:${head}`) : foldOpen(arrangement, { kind: "head", head }),
      )
    },
    [arrange, openHeads],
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
  const openBlock = useCallback((block: string) => arrange("raise", (arrangement) => openBlockPane(arrangement, block)), [arrange])
  const openSurface = useCallback(
    (surface: SurfaceName) => {
      openBeside({ kind: "name", head: surface.head, key: surface.key })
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
      surfaces={index.surfaces}
      maps={index.maps}
      busyHeads={index.busyHeads}
      center={ui.center}
      view={ui.view}
      besideIds={paneIds}
      activePaneId={ui.aux.open ? activePaneId : ""}
      folded={ui.folded}
      onToggleFolded={toggleFolded}
      onSelectHead={selectHead}
      onOpenHeadBeside={toggleHead}
      onOpenSurface={openSurface}
      onOpenStoreBlock={(block) => {
        openBlock(block)
        if (narrow) setUi((prior) => ({ ...prior, nav: { ...prior.nav, open: false } }))
      }}
      views={index.views}
      onOpenView={(process) => {
        openBeside({ kind: "live-view", process })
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
      active={activePaneId}
      surfaces={index.surfaces}
      views={index.views}
      liveProcesses={index.liveProcesses}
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
      {Platform.OS === "web" && createElement("style", null, `${THEME_CSS}\n${DOC_CSS}\n${CODE_THEME_CSS}\n${SHELL_CHROME_CSS}`)}
      <StatusBar style="auto" />
      <View id="berry-titlebar" style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.headerLead}>
            <Pressable
              role="button"
              accessibilityLabel={ui.nav.open ? "hide navigator" : "show navigator"}
              onPress={() => setUi((prior) => ({ ...prior, nav: { ...prior.nav, open: !prior.nav.open } }))}
              hitSlop={8}
            >
              <Ionicons name="list-outline" size={18} color={ui.nav.open ? color.accent : color.inkSecondary} />
            </Pressable>
            <Text style={styles.titleBrand}>Berry</Text>
          </View>
          <View style={styles.headerActions}>
            <Pressable role="button" accessibilityLabel={ui.view === "graph" ? "back to the conversation" : "open the record"} onPress={toggleGraph} hitSlop={8}>
              <Ionicons name="git-network-outline" size={17} color={ui.view === "graph" ? color.accent : color.inkSecondary} />
            </Pressable>
            <Pressable role="button" accessibilityLabel="open settings" onPress={() => setSettingsOpen(true)} hitSlop={8}>
              <Ionicons name="settings-outline" size={17} color={color.inkSecondary} />
            </Pressable>
            <Pressable
              role="button"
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
              <HeadPane
                key={`${ui.line}·${ui.center}`}
                serverUrl={serverUrl}
                head={ui.center}
                onToggleHead={toggleHead}
                openHeads={openHeads}
                onOpenBeside={openFileBeside}
                onOpenName={openName}
                {...(callable ? { onDial: dial } : {})}
              />
            )}
            {/* The one call panel floats over the center WHATEVER it
                shows — head or graph — and survives every navigation:
                the media path lives with the shell, not with a pane. */}
            <CallPanel streams={callStreams} autoJoin={dialing} onHangUp={hangUp} />
          </View>
          {!narrow && ui.aux.open && (
            <Splitter
              dock="after"
              width={auxWidth}
              container={container}
              defaultWidth={DEFAULT_UI_STATE.aux.width}
              onWidth={(width) => setUi((prior) => ({ ...prior, aux: { open: true, width } }))}
              onClose={() => setUi((prior) => ({ ...prior, aux: { ...prior.aux, open: false } }))}
              label="resize side dock"
            />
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
            <Pressable
              accessibilityLabel="dismiss side dock"
              style={styles.backdrop}
              onPress={() => setUi((prior) => ({ ...prior, aux: { ...prior.aux, open: false } }))}
            />
          )}
          {/* THE DOCK LIVES: one element whatever the presentation —
              split, overlay, or folded away to zero size. Mounting
              followed visibility once, and every dock toggle killed
              the attach guests living inside (a browser died mid-song
              to a chip click). Presentation is style; identity is
              this one mount. */}
          <View
            style={
              ui.aux.open
                ? narrow
                  ? [styles.overlay, styles.overlayRight, { width: Math.min(380, container - 44) }]
                  : [styles.auxDock, { width: auxWidth }]
                : styles.auxDockFolded
            }
          >
            {auxPane}
          </View>
        </View>
      </KeyboardAvoidingView>
      {/* §10.22 THE MODEL BAR: the shell's floor states the center
          head's resolved model — the machine's fact — and opens the
          machine's catalog to pick from; the pick applies to the very
          next pass. */}
      <ModelBar api={api} head={ui.center} heads={index.heads} onChanged={index.refresh} />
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
  headerActions: { flexDirection: "row", alignItems: "center", gap: 14 },
  body: { flex: 1 },
  row: { flex: 1, flexDirection: "row", alignItems: "stretch" },
  navDock: { backgroundColor: color.panel },
  center: { flex: 1, minWidth: 0 },
  auxDock: { backgroundColor: color.panel },
  // The folded dock is a zero-sized LIVING element (the webview
  // canon): its guests keep their content and audio.
  auxDockFolded: { position: "absolute", width: 0, height: 0, overflow: "hidden" },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: color.scrim },
  overlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    backgroundColor: color.panel,
    boxShadow: `0 8px 24px ${color.shadow}`,
  },
  overlayLeft: { left: 0, borderRightWidth: 1, borderRightColor: color.border },
  overlayRight: { right: 0, borderLeftWidth: 1, borderLeftColor: color.border },
})
