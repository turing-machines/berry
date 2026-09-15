import { Ionicons } from "@expo/vector-icons"
import { Alert, Pressable, Text, View } from "react-native"
import { clientEnvironment } from "./client-environment"
import { downloadUri, MediaPane } from "./attachments.tsx"
import type { DockContent, MediaEntry } from "./presentation-types.ts"
import { InfoPane } from "./info-pane.tsx"
import { StatePanel } from "./state-panel.tsx"
import { ScreenPane } from "./screen-pane"
import { BrowserPane } from "./browser-pane.tsx"
import { ScreensPane } from "./screens-pane.tsx"
import { SessionPane } from "./session-pane.tsx"
import { color, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"

export const AuxDock = ({ content, machine, narrow = false, onClose, onContent, onMedia }: Readonly<{
  content: DockContent
  machine: MachineHandle
  /** On a phone the pane is the whole screen and closes with a back arrow. */
  narrow?: boolean
  onClose(): void
  onContent(content: DockContent): void
  onMedia(entries: readonly MediaEntry[], index: number): void
}>) => (
  <View style={styles.pane}>
    <View style={styles.tabs}>
      <View style={styles.tab}>
        <Ionicons name={content.kind === "state" ? "options-outline" : content.kind === "info" ? "information-circle-outline" : "document-outline"} size={13} color={color.inkSecondary} />
        <Text numberOfLines={1} style={styles.tabText}>{content.kind === "state" ? "Machine details" : content.kind === "info" ? "Berry" : content.kind === "session" ? "Conversation" : content.kind === "screen" || content.kind === "screens" ? "Screens" : content.kind === "browser" ? "Browser" : content.entries[content.index]?.name ?? content.entries[content.index]?.mediaType ?? "Data"}</Text>
      </View>
      {content.kind === "media" && content.entries[content.index] !== undefined && <Pressable accessibilityLabel="Download file" onPress={() => { const entry = content.entries[content.index]; if (entry !== undefined) void clientEnvironment.download(downloadUri(entry)).catch(error => Alert.alert("Download failed", error instanceof Error ? error.message : "Please try again.")) }} hitSlop={7} style={styles.close}>
        <Ionicons name="download-outline" size={16} color={color.inkSecondary} />
      </Pressable>}
      <Pressable accessibilityLabel="Close side dock" onPress={onClose} hitSlop={7} style={styles.close}>
        <Ionicons name={narrow ? "chevron-back" : "chevron-forward"} size={16} color={color.inkSecondary} />
      </Pressable>
    </View>
    {content.kind === "state" ? <StatePanel machine={machine} /> : content.kind === "info" ? <InfoPane machine={machine} server={content.server} onContent={onContent} onMedia={onMedia} /> : content.kind === "session" ? <SessionPane key={`${content.server}/${content.sessid}`} server={content.server} sessid={content.sessid} onContent={onContent} /> : content.kind === "screens" ? <ScreensPane server={content.server} head={machine.head} /> : content.kind === "browser" ? <BrowserPane server={content.server} /> : content.kind === "screen" ? <ScreenPane key={`${content.server}/${content.address}`} server={content.server} address={content.address} /> : (
      <View style={styles.media}>
        {content.entries[content.index] === undefined ? null : <MediaPane entry={content.entries[content.index]} autoplay />}
        {content.entries.length > 1 && (
          <View style={styles.pager}>
            <Pressable disabled={content.index === 0} onPress={() => onContent({ ...content, index: content.index - 1 })}><Ionicons name="chevron-back" size={18} color={color.inkSecondary} /></Pressable>
            <Text style={styles.count}>{`${content.index + 1} / ${content.entries.length}`}</Text>
            <Pressable disabled={content.index === content.entries.length - 1} onPress={() => onContent({ ...content, index: content.index + 1 })}><Ionicons name="chevron-forward" size={18} color={color.inkSecondary} /></Pressable>
          </View>
        )}
      </View>
    )}
  </View>
)

const styles = themedStyles(() => ({
  pane: { flex: 1, backgroundColor: color.panel },
  tabs: { flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 8, paddingRight: 7, paddingTop: 6, borderBottomWidth: 1, borderBottomColor: color.border },
  tab: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", borderTopLeftRadius: 8, borderTopRightRadius: 8, borderWidth: 1, borderBottomWidth: 0, borderColor: color.border, backgroundColor: color.surface, paddingHorizontal: 10, paddingVertical: 5 },
  tabText: { flex: 1, color: color.ink, fontSize: 11, fontWeight: "600" },
  close: { padding: 6 },
  media: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", padding: 14, gap: 12 },
  pager: { flexDirection: "row", alignItems: "center", gap: 18 },
  count: { color: color.inkMuted, fontSize: 11 },
}))
