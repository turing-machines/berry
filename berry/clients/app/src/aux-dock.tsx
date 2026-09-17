import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useRef } from "react"
import { Alert, Platform, Pressable, Text, View } from "react-native"
import type { Slot } from "./browser-layer.tsx"
import { clientEnvironment } from "./client-environment"
import { downloadUri, MediaSurface } from "./attachments.tsx"
import { ActivityPane } from "./activity-pane.tsx"
import type { DockContent, MediaEntry } from "./presentation-types.ts"
import { InfoPane } from "./info-pane.tsx"
import { StatePanel } from "./state-panel.tsx"
import { ScreenPane } from "./screen-pane"
import { BrowserPane } from "./browser-pane.tsx"
import { ScreensPane } from "./screens-pane.tsx"
import { SessionPane } from "./session-pane.tsx"
import { RecordingPane } from "./recording-pane.tsx"
import { color, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"

/** Where the dock shows the browser. On the web the pages are laid over this slot from the workspace's browser
 * layer, so that leaving the tab never unmounts them; the slot reports its place in the window and, on leaving,
 * that it is gone. */
const BrowserSlot = ({ container, onSlot }: Readonly<{ container: number; onSlot(slot: Slot | undefined): void }>) => {
  const ref = useRef<View>(null)
  const measure = useCallback(() => {
    const rect = (ref.current as unknown as { getBoundingClientRect?(): DOMRect } | null)?.getBoundingClientRect?.()
    if (rect !== undefined && rect.width > 0 && rect.height > 0) onSlot({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
  }, [onSlot])
  useEffect(() => { measure() }, [measure, container])
  useEffect(() => () => onSlot(undefined), [onSlot])
  return <View ref={ref} style={styles.slot} onLayout={measure} />
}

/** The dock's pages that the Berry card leads to; each keeps the way back to the card, the way a details page does. */
const FROM_INFO = new Set<DockContent["kind"]>(["activity", "state", "screens", "browser", "session", "recording", "screen"])

export const AuxDock = ({ content, machine, server, container, narrow = false, onClose, onContent, onMedia, onBrowserSlot }: Readonly<{
  content: DockContent
  machine: MachineHandle
  server: string
  /** The workspace's width: the browser slot measures itself again when it changes. */
  container: number
  onBrowserSlot(slot: Slot | undefined): void
  /** On a phone the pane is the whole screen and closes with a back arrow. */
  narrow?: boolean
  onClose(): void
  onContent(content: DockContent): void
  onMedia(entries: readonly MediaEntry[], index: number): void
}>) => (
  <View style={styles.pane}>
    <View id="berry-dock-tabs" style={styles.tabs}>
      {FROM_INFO.has(content.kind) && <Pressable role="button" accessibilityLabel="Back to Berry" onPress={() => onContent({ kind: "info", server })} hitSlop={7} style={styles.close}>
        <Ionicons name="chevron-back" size={16} color={color.inkSecondary} />
      </Pressable>}
      <View style={styles.tab}>
        <Ionicons name={content.kind === "state" ? "options-outline" : content.kind === "info" ? "information-circle-outline" : content.kind === "activity" ? "pulse-outline" : content.kind === "recording" ? "recording-outline" : "document-outline"} size={13} color={color.inkSecondary} />
        <Text numberOfLines={1} style={styles.tabText}>{content.kind === "state" ? "Machine details" : content.kind === "activity" ? "Activity" : content.kind === "info" ? "Berry" : content.kind === "session" ? "Conversation" : content.kind === "recording" ? "Recording" : content.kind === "screen" || content.kind === "screens" ? "Screens" : content.kind === "browser" ? "Browser" : content.entries[content.index]?.name ?? content.entries[content.index]?.mediaType ?? "Data"}</Text>
      </View>
      {content.kind === "media" && content.entries[content.index] !== undefined && <Pressable role="button" accessibilityLabel="Download file" onPress={() => { const entry = content.entries[content.index]; if (entry !== undefined) void clientEnvironment.download(downloadUri(entry)).catch(error => Alert.alert("Download failed", error instanceof Error ? error.message : "Please try again.")) }} hitSlop={7} style={styles.close}>
        <Ionicons name="download-outline" size={16} color={color.inkSecondary} />
      </Pressable>}
      <Pressable role="button" accessibilityLabel="Close side dock" onPress={onClose} hitSlop={7} style={styles.close}>
        <Ionicons name={narrow ? "chevron-back" : "chevron-forward"} size={16} color={color.inkSecondary} />
      </Pressable>
    </View>
    {content.kind === "state" ? <StatePanel machine={machine} /> : content.kind === "activity" ? <ActivityPane machine={machine} /> : content.kind === "info" ? <InfoPane machine={machine} server={content.server} onContent={onContent} onMedia={onMedia} /> : content.kind === "session" ? <SessionPane key={`${content.server}/${content.sessid}`} server={content.server} sessid={content.sessid} onContent={onContent} /> : content.kind === "recording" ? <RecordingPane key={`${content.server}/${content.id}`} server={content.server} id={content.id} onContent={onContent} /> : content.kind === "screens" ? <ScreensPane server={content.server} head={machine.head} /> : content.kind === "browser" ? (Platform.OS === "web" ? <BrowserSlot container={container} onSlot={onBrowserSlot} /> : <BrowserPane server={content.server} />) : content.kind === "screen" ? <ScreenPane key={`${content.server}/${content.address}`} server={content.server} address={content.address} /> : (
      <MediaSurface entries={content.entries} index={content.index} onIndex={index => onContent({ ...content, index })} onClose={onClose} tone="panel" label="Dismiss media" />
    )}
  </View>
)

const styles = themedStyles(() => ({
  pane: { flex: 1, backgroundColor: color.panel },
  tabs: { flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 8, paddingRight: 7, paddingTop: 6, borderBottomWidth: 1, borderBottomColor: color.border },
  tab: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", borderTopLeftRadius: 8, borderTopRightRadius: 8, borderWidth: 1, borderBottomWidth: 0, borderColor: color.border, backgroundColor: color.surface, paddingHorizontal: 10, paddingVertical: 5 },
  tabText: { flex: 1, color: color.ink, fontSize: 11, fontWeight: "600" },
  close: { padding: 6 },
  slot: { flex: 1, minHeight: 0 },
}))
