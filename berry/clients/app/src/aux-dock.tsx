import { Ionicons } from "@expo/vector-icons"
import { useMemo } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { entriesOf, MediaSurface, metaLabel, Pager } from "./attachments.tsx"
import type { AttachmentEntry } from "./attachments.tsx"
import { spell } from "./address.ts"
import { ContextPane } from "./context-pane.tsx"
import { RecordPane } from "./record-pane.tsx"
import { SightPanel } from "./sight-panel.tsx"
import { StatePanel } from "./state-panel.tsx"
import type { MachineHandle } from "./use-machine.ts"
import type { PaneJson } from "./ui-state.ts"
import { color } from "./theme.ts"

/**
 * THE AUX DOCK (trailing side), the legacy's law: ONE pane beside the
 * conversation and different content takes the slot — a file, the
 * register panel; whatever opens next replaces what stood. Content is
 * the PERSISTED pane (ui-state's plain JSON): refs in, entries derived
 * against the live page here — a reload restores the slot. The ✕
 * gives the room back to the center.
 */
export const AuxDock = ({
  content,
  machine,
  onClose,
  onIndex,
  view,
  onView,
  onSight,
  onContext,
  onMedia,
  onOpenRecord,
  canBack,
  canForward,
  onBack,
  onForward,
}: {
  content: PaneJson
  machine: MachineHandle
  onClose: () => void
  onIndex: (index: number) => void
  /** the feed's context lens, handed through to the state panel's rows */
  view?: string
  onView?: (key: string, label: string) => void
  /** open a context's sight — handed through to the state panel's rows */
  onSight?: (process: string | undefined, label: string) => void
  /** open a context's pane — the state panel's rows and a thread's nested handles */
  onContext?: (key: string, label: string) => void
  /** media out of a thread: different content takes the slot */
  onMedia?: (entries: readonly AttachmentEntry[], index: number) => void
  /** Open an address target in the record pane. */
  onOpenRecord?: (address: string) => void
  /** the browser's two moves over the dock's pages (ui-state: the history) */
  canBack?: boolean
  canForward?: boolean
  onBack?: () => void
  onForward?: () => void
}) => {
  const entries = useMemo(
    () => (content.kind === "media" ? entriesOf(content.refs, machine.descriptors, machine.api.payloadUrl) : []),
    [content, machine.descriptors, machine.api.payloadUrl],
  )
  const entry = content.kind === "media" ? entries[content.index] : undefined
  if (content.kind === "media" && entry === undefined) return null
  return (
    <View style={styles.pane}>
      <View style={styles.header}>
        <View style={styles.nav}>
          <Pressable role="button" accessibilityLabel="back" disabled={canBack !== true} style={styles.action} onPress={onBack} hitSlop={6}>
            <Ionicons name="chevron-back" size={16} color={canBack === true ? color.inkSecondary : color.border} />
          </Pressable>
          <Pressable role="button" accessibilityLabel="forward" disabled={canForward !== true} style={styles.action} onPress={onForward} hitSlop={6}>
            <Ionicons name="chevron-forward" size={16} color={canForward === true ? color.inkSecondary : color.border} />
          </Pressable>
        </View>
        <View style={styles.titleBlock}>
          <Text style={styles.title} numberOfLines={1}>
            {content.kind === "sight" || content.kind === "context"
              ? content.label
              : content.kind === "record"
                ? spell(content.address)
                : entry === undefined
                  ? "state"
                  : entry.name}
          </Text>
          {content.kind === "sight" ? (
            <Text style={styles.meta} numberOfLines={1}>
              sight — what this context sees when it next runs
            </Text>
          ) : content.kind === "context" ? (
            <Text style={styles.meta} numberOfLines={1}>
              context — its stretch of the record
            </Text>
          ) : content.kind === "record" ? (
            <Text style={styles.meta} numberOfLines={1}>
              record — address target
            </Text>
          ) : entry !== undefined ? (
            <Text style={styles.meta} numberOfLines={1}>
              {metaLabel(entry)}
            </Text>
          ) : null}
        </View>
        <Pressable role="button" accessibilityLabel="close pane" style={styles.action} onPress={onClose} hitSlop={6}>
          <Ionicons name="close" size={16} color={color.inkSecondary} />
        </Pressable>
      </View>
      {content.kind === "sight" ? (
        <SightPanel machine={machine} {...(content.process === undefined ? {} : { process: content.process })} />
      ) : content.kind === "context" ? (
        <ContextPane
          machine={machine}
          holdKey={content.key}
          onContext={onContext ?? (() => undefined)}
          onOpen={onMedia ?? (() => undefined)}
          onOpenRecord={onOpenRecord ?? (() => undefined)}
        />
      ) : content.kind === "record" ? (
        <RecordPane machine={machine} address={content.address} onOpenRecord={onOpenRecord ?? (() => undefined)} />
      ) : entry === undefined ? (
        <StatePanel machine={machine} {...(view === undefined ? {} : { view })} {...(onView === undefined ? {} : { onView })} {...(onSight === undefined ? {} : { onSight })} />
      ) : (
        <View style={styles.body} pointerEvents="box-none">
          <MediaSurface entry={entry} tone="panel" />
        </View>
      )}
      {content.kind === "media" && <Pager index={content.index} count={entries.length} onIndex={onIndex} tone="panel" />}
    </View>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1, backgroundColor: color.panel },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: color.border,
  },
  nav: { flexDirection: "row", alignItems: "center", marginLeft: -6 },
  titleBlock: { flex: 1, gap: 1 },
  title: { fontSize: 14, fontWeight: "600", color: color.ink },
  meta: { fontSize: 11, color: color.inkMuted },
  action: { padding: 6, borderRadius: 8 },
  // bounded like the viewer's body: the media's maxHeight needs a real
  // ceiling or a portrait video renders past the pane
  body: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
})
