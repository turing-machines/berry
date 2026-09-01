import { Ionicons } from "@expo/vector-icons"
import { useMemo } from "react"
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { entriesOf, MediaSurface, metaLabel, Pager } from "./attachments.tsx"
import type { AttachmentEntry } from "./attachments.tsx"
import { ChatPane } from "./chat-pane.tsx"
import { foldSurfaces, viewEventsOf } from "./feed.ts"
import { PageFrame } from "./page-frame.tsx"
import { PaneGuest } from "./pane-guest.tsx"
import { ViewFrame } from "./view-frame.tsx"
import { SightPanel } from "./sight-panel.tsx"
import { StatePanel } from "./state-panel.tsx"
import type { MachineHandle } from "./use-machine.ts"
import type { PaneJson } from "./ui-state.ts"
import { color } from "./theme.ts"

/** One tab's caption, derived from its plain JSON — never stored. */
const tabLabel = (pane: PaneJson): string => {
  if (pane.kind === "state") return "state"
  if (pane.kind === "sight" || pane.kind === "frame") return pane.label
  if (pane.kind === "surface") return pane.name
  if (pane.kind === "view") return pane.title
  const named = pane.refs[pane.index]?.name ?? pane.refs[0]?.name
  return named === undefined || named === "" ? "media" : named
}

/**
 * THE AUX DOCK (trailing side): TABS beside the conversation — every
 * opened content stands as a tab, the strip switches and closes them,
 * and the fold (✕ at the strip's end) hides the arrangement without
 * losing it. Content is the PERSISTED tab (ui-state's plain JSON):
 * refs in, entries derived against the live page here — a reload
 * restores the tabs whole.
 */
export const AuxDock = ({
  content,
  tabs,
  active,
  machine,
  onClose,
  onTab,
  onCloseTab,
  onIndex,
  view,
  onView,
  onSight,
  onFrame,
  onMedia,
  onOpenMemory,
}: {
  /** the standing tab's content — tabs[active], handed resolved */
  content: PaneJson
  tabs: readonly PaneJson[]
  active: number
  machine: MachineHandle
  /** fold the dock: the tabs stand, the content unmounts */
  onClose: () => void
  onTab: (at: number) => void
  onCloseTab: (at: number) => void
  onIndex: (index: number) => void
  /** the feed's context lens, handed through to the state panel's rows */
  view?: string
  onView?: (key: string, label: string) => void
  /** open a context's sight — handed through to the state panel's rows */
  onSight?: (process: string | undefined, label: string) => void
  /** open a frame's pane — the stack's rows and a thread's call cards */
  onFrame?: (key: string, label: string) => void
  /** media out of a thread: different content takes the slot */
  onMedia?: (entries: readonly AttachmentEntry[], index: number) => void
  /** Open an address target on the routed memory screen. */
  onOpenMemory?: (address: string) => void
}) => {
  const entries = useMemo(
    () => (content.kind === "media" ? entriesOf(content.refs, machine.descriptors, { payload: machine.api.payloadUrl, bundle: machine.api.bundleUrl }) : []),
    [content, machine.descriptors, machine.api.payloadUrl, machine.api.bundleUrl],
  )
  // THE SURFACE PANE holds the key, never the block: the present face is
  // re-derived from the trace on every projection, so a re-declaration
  // swaps the content and a reload shows the present face.
  const surface = useMemo(
    () => (content.kind === "surface" && machine.page !== undefined
      ? foldSurfaces(machine.page).find((held) => held.context === content.context && held.name === content.name)
      : undefined),
    [content, machine.page],
  )
  const face = useMemo(
    () => (surface?.face === undefined
      ? undefined
      : entriesOf([{ block: surface.face, name: content.kind === "surface" ? content.name : "" }], machine.descriptors, { payload: machine.api.payloadUrl, bundle: machine.api.bundleUrl })[0]),
    [surface, content, machine.descriptors, machine.api.payloadUrl, machine.api.bundleUrl],
  )
  // THE VIEW PANE holds the process identity only: the URL re-resolves
  // from the live registry's page row on every render, so a dead
  // process's historical address never returns.
  const liveView = content.kind === "view" ? machine.page?.views.find((held) => held.process === content.process) : undefined
  // THE PERSISTENT SLOTS (the legacy's webview canon): every live pane
  // view whose TAB stands holds a slot — the browser guest must never
  // remount on a tab SWITCH (a switch once killed it mid-song), while
  // CLOSING the tab extinguishes it like a real browser tab. The active
  // slot fills the content area; the others stand zero-sized, content
  // and audio intact.
  const slots = useMemo(
    () => (machine.page === undefined ? [] : machine.page.views.filter((held) => held.kind === "pane" && tabs.some((tab) => tab.kind === "view" && tab.process === held.process))),
    [machine.page, tabs],
  )
  const entry = content.kind === "media" ? entries[content.index] : undefined
  if (content.kind === "media" && entry === undefined) return null
  return (
    <View style={styles.pane}>
      <View style={styles.tabRow}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabStrip}>
          {tabs.map((held, at) => (
            <Pressable
              key={at}
              role="tab"
              accessibilityLabel={`show the ${tabLabel(held)} tab`}
              accessibilityState={{ selected: at === active }}
              style={[styles.tab, at === active && styles.tabActive]}
              onPress={() => onTab(at)}
            >
              <Text style={[styles.tabText, at === active && styles.tabTextActive]} numberOfLines={1}>
                {tabLabel(held)}
              </Text>
              <Pressable role="button" accessibilityLabel={`close the ${tabLabel(held)} tab`} onPress={() => onCloseTab(at)} hitSlop={6}>
                <Ionicons name="close" size={12} color={at === active ? color.ink : color.inkMuted} />
              </Pressable>
            </Pressable>
          ))}
        </ScrollView>
        <Pressable role="button" accessibilityLabel="fold the dock — the tabs stand" style={styles.action} onPress={onClose} hitSlop={6}>
          <Ionicons name="chevron-forward" size={16} color={color.inkSecondary} />
        </Pressable>
      </View>
      {/* THE TAB IS THE NAME: the strip already captions this content, so
          the pane never repeats it — the header survives only where it
          states something the tab does not (the content's standing), and
          a live view has no header at all: ViewFrame's own bar speaks. */}
      {(() => {
        const standing = content.kind === "sight"
          ? "sight — what this context sees when it next runs"
          : content.kind === "frame"
            ? "frame — its stretch of the lineage"
            : content.kind === "surface"
              ? (face === undefined ? "surface — the record's present face" : `surface — ${metaLabel(face)}`)
              : content.kind === "media" && entry !== undefined
                ? metaLabel(entry)
                : undefined
        return standing === undefined ? null : (
          <View style={styles.header}>
            <Text style={styles.meta} numberOfLines={1}>
              {standing}
            </Text>
          </View>
        )
      })()}
      <View style={styles.content}>
      {content.kind === "view" ? (
        liveView !== undefined ? (
          liveView.kind === "route" ? (
            <ViewFrame url={machine.api.processRouteUrl(liveView.process)} title={content.title} />
          ) : null /* a pane view presents through its persistent slot below */
        ) : (
          <View style={styles.body}>
            <Text style={styles.meta}>
              {machine.page === undefined ? "connecting" : "The process ended — its live view is gone; the record keeps what it delivered."}
            </Text>
          </View>
        )
      ) : content.kind === "surface" ? (
        face !== undefined && surface?.face !== undefined ? (
          // A PRESENTED page executes here — the model's deliberate naming,
          // never the feed's reading; every other face keeps its ordinary
          // reader, and history still does not execute.
          face.mediaType?.toLowerCase().startsWith("text/html") === true ? (
            <PageFrame
              uri={machine.api.viewUrl(surface.face)}
              title={content.name}
              view={{ source: surface.output, slot: surface.slot }}
              events={machine.page === undefined ? [] : viewEventsOf(machine.page, { source: surface.output, slot: surface.slot })}
              onReport={(report) => machine.act({ source: surface.output, slot: surface.slot }, report)}
            />
          ) : face.kind === "tree" && face.children?.some((child) => child.name === "index.html") === true ? (
            <PageFrame
              uri={machine.api.viewUrl(surface.face, "index.html")}
              title={content.name}
              view={{ source: surface.output, slot: surface.slot }}
              events={machine.page === undefined ? [] : viewEventsOf(machine.page, { source: surface.output, slot: surface.slot })}
              onReport={(report) => machine.act({ source: surface.output, slot: surface.slot }, report)}
            />
          ) : (
            <View style={styles.body} pointerEvents="box-none">
              <MediaSurface entry={face} tone="panel" api={machine.api} />
            </View>
          )
        ) : (
          <View style={styles.body}>
            <Text style={styles.meta}>
              {machine.page === undefined
                ? "connecting"
                : surface === undefined
                  ? "no declaration of this name stands in the visible trace"
                  : "the name stands cleared — the record keeps every former face"}
            </Text>
          </View>
        )
      ) : content.kind === "sight" ? (
        <SightPanel machine={machine} {...(content.process === undefined ? {} : { process: content.process })} />
      ) : content.kind === "frame" ? (
        <ChatPane
          machine={machine}
          frame={content.key}
          onFrame={onFrame ?? (() => undefined)}
          onDock={onMedia ?? (() => undefined)}
          onOpenMemory={onOpenMemory ?? (() => undefined)}
        />
      ) : entry === undefined ? (
        <StatePanel machine={machine} {...(view === undefined ? {} : { view })} {...(onView === undefined ? {} : { onView })} {...(onSight === undefined ? {} : { onSight })} {...(onOpenMemory === undefined ? {} : { onOpenMemory })} />
      ) : (
        <View style={styles.body} pointerEvents="box-none">
          <MediaSurface entry={entry} tone="panel" api={machine.api} />
        </View>
      )}
      {slots.map((slot) => {
        const shown = content.kind === "view" && content.process === slot.process
        return (
          <View key={slot.process} style={shown ? styles.slotShown : styles.slotHidden} pointerEvents={shown ? "auto" : "none"}>
            <PaneGuest process={slot.process} wireUrl={machine.api.paneHostUrl(slot.process)} title={slot.title} />
          </View>
        )
      })}
      </View>
      {content.kind === "media" && <Pager index={content.index} count={entries.length} onIndex={onIndex} tone="panel" />}
    </View>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1, backgroundColor: color.panel },
  tabRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 8,
    paddingRight: 6,
    paddingTop: 6,
    backgroundColor: color.panel,
  },
  tabStrip: { flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 6 },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: 180,
    borderTopLeftRadius: 8,
    borderTopRightRadius: 8,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: color.border,
    backgroundColor: color.fill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  tabActive: { backgroundColor: color.surface },
  tabText: { flexShrink: 1, fontSize: 11, color: color.inkMuted },
  tabTextActive: { color: color.ink, fontWeight: "600" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: color.border,
  },
  meta: { fontSize: 11, color: color.inkMuted },
  action: { padding: 6, borderRadius: 8 },
  // bounded like the viewer's body: the media's maxHeight needs a real
  // ceiling or a portrait video renders past the pane
  body: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
  content: { flex: 1, minHeight: 0 },
  // the active slot fills the content area over the pane switch; a
  // resting slot is a zero-sized LIVING element (the webview canon:
  // hide by zero size, never unmount — content and audio stay)
  slotShown: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: color.panel },
  slotHidden: { position: "absolute", width: 0, height: 0, overflow: "hidden" },
})
