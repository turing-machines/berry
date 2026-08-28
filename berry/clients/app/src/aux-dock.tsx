import { Ionicons } from "@expo/vector-icons"
import { useMemo } from "react"
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { entriesOf, MediaSurface, metaLabel, Pager } from "./attachments.tsx"
import type { AttachmentEntry } from "./attachments.tsx"
import { ChatPane } from "./chat-pane.tsx"
import { foldSurfaces, viewEventsOf } from "./feed.ts"
import { PageFrame } from "./page-frame.tsx"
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
      <View style={styles.header}>
        <View style={styles.titleBlock}>
          <Text style={styles.title} numberOfLines={1}>
            {content.kind === "sight" || content.kind === "frame"
              ? content.label
              : content.kind === "surface"
                ? content.name
                : content.kind === "view"
                  ? content.title
                  : entry === undefined
                    ? "state"
                    : entry.name}
          </Text>
          {content.kind === "view" ? (
            <Text style={styles.meta} numberOfLines={1}>
              {liveView === undefined ? "live view — the process ended" : "live view — direct input, off the record"}
            </Text>
          ) : content.kind === "sight" ? (
            <Text style={styles.meta} numberOfLines={1}>
              sight — what this context sees when it next runs
            </Text>
          ) : content.kind === "frame" ? (
            <Text style={styles.meta} numberOfLines={1}>
              frame — its stretch of the lineage
            </Text>
          ) : content.kind === "surface" ? (
            <Text style={styles.meta} numberOfLines={1}>
              {face === undefined ? "surface — the record's present face" : `surface — ${metaLabel(face)}`}
            </Text>
          ) : entry !== undefined ? (
            <Text style={styles.meta} numberOfLines={1}>
              {metaLabel(entry)}
            </Text>
          ) : null}
        </View>
      </View>
      {content.kind === "view" ? (
        liveView !== undefined ? (
          <ViewFrame url={liveView.url} title={content.title} />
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
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: color.border,
  },
  titleBlock: { flex: 1, gap: 1 },
  title: { fontSize: 14, fontWeight: "600", color: color.ink },
  meta: { fontSize: 11, color: color.inkMuted },
  action: { padding: 6, borderRadius: 8 },
  // bounded like the viewer's body: the media's maxHeight needs a real
  // ceiling or a portrait video renders past the pane
  body: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
})
