import { Ionicons } from "@expo/vector-icons"
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { WireMessage } from "../../../server/wire.ts"
import { dataEntries } from "./attachments.tsx"
import { VideoTile } from "./video-tile"
import { sessionStanding, workStatus } from "./feed-rows.ts"
import type { DockContent, MediaEntry } from "./presentation-types.ts"
import { color, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"

const VISUAL = /^(?:image|video)\//
const clock = (ms: number): string => `${Math.floor(Math.max(0, ms) / 60_000)}:${String(Math.floor(Math.max(0, ms) / 1000) % 60).padStart(2, "0")}`
const TILE = 88

/** What the conversation holds, the way a messenger's contact page lists it: media, documents, pages,
 * threads. Everything here is already in the feed; this is the shortcut to it. */
export const InfoPane = ({ machine, server, onContent, onMedia, onChat }: Readonly<{
  machine: MachineHandle
  server: string
  onContent(content: DockContent): void
  onMedia(entries: readonly MediaEntry[], index: number): void
  /** Back to the chat: the card's way to the conversation it is the card of. */
  onChat(): void
}>) => {
  const messages = machine.conversation?.messages ?? []
  const unique = new Map<string, MediaEntry>()
  for (const message of messages) {
    const parts = [...message.content, ...("media" in message ? message.media ?? [] : []), ...("files" in message ? message.files ?? [] : [])]
    for (const entry of dataEntries(parts, machine.data)) if (!unique.has(entry.address)) unique.set(entry.address, entry)
  }
  const entries = [...unique.values()].reverse()
  const media = entries.filter(entry => VISUAL.test(entry.mediaType))
  const documents = entries.filter(entry => !VISUAL.test(entry.mediaType))
  // The sessions open on the machine now, as the machine lists them: a task's line leaves the list when it ends, and
  // its ending stands in the feed with a link to its transcript.
  const sessions = machine.sessions.filter(session => session.kind === "task" && session.status !== "terminal")
  const chat = machine.sessions.find(session => session.kind === "chat")
  const calls = messages.filter((message: WireMessage) => message.session?.kind === "voice").length
  // What the chat itself is at right now; every task says its own on its row.
  const working = workStatus(messages, machine.busy)
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
      <View style={styles.identity}>
        <View style={styles.avatar}><Text style={styles.avatarText}>B</Text></View>
        <Text style={styles.name}>Berry</Text>
        <Text style={styles.subtitle}>{machine.live ? "Your machine, online" : "Your machine, reconnecting…"}</Text>
      </View>
      <View style={styles.group}>
        <Row icon="desktop-outline" label="Screens" detail="Pages Berry made for you" onPress={() => onContent({ kind: "screens", server })} />
        <Row icon="globe-outline" label="Browser" detail={machine.browsers.length ? `${machine.browsers.length} open` : "Nothing open"} onPress={() => onContent({ kind: "browser", server })} />
        {calls > 0 && <Row icon="call-outline" label="Calls" detail={`${calls} in this conversation`} />}
      </View>
      {machine.recordings.length > 0 && <>
        <Text style={styles.section}>RECORDINGS</Text>
        <View style={styles.group}>
          {machine.recordings.slice(0, 30).map(recording => <Row key={recording.id} icon={recording.status === "open" ? "recording" : "recording-outline"} live={recording.status === "open"}
            label={recording.began === undefined ? "Recording" : new Date(recording.began).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
            detail={recording.status === "open" ? "Recording…" : `${recording.began !== undefined && recording.ended !== undefined ? `${clock(Date.parse(recording.ended) - Date.parse(recording.began))} · ` : ""}${recording.count} ${recording.count === 1 ? "line" : "lines"}`}
            onPress={() => onContent({ kind: "recording", id: recording.id, server })} />)}
        </View>
      </>}
      {/* The chat's row leads to the chat itself: its session is the conversation on the main screen, and the dock
          showing the same feed a second time was a way to nowhere. */}
      {/* What the machine is doing, as its sessions: the chat's own line first, then every open task, each saying what
          it is at and opening its work; a task's row holds its Stop, the same road as the composer's. */}
      {(chat !== undefined || sessions.length > 0) && <>
        <Text style={styles.section}>SESSIONS</Text>
        <View style={styles.group}>
          {chat !== undefined && <Row icon="chatbubble-ellipses-outline" live={working !== undefined} label="Chat" detail={working ?? "Idle"} onPress={onChat} />}
          {sessions.map(session => <Row key={session.sessid} icon="briefcase-outline" live={session.busy} label={session.title ?? session.name} detail={sessionStanding(session)}
            onPress={() => onContent({ kind: "session", sessid: session.sessid, server })} onStop={() => { void machine.interrupt(session.sessid) }} />)}
        </View>
      </>}
      <Text style={styles.section}>MEDIA</Text>
      {media.length === 0 ? <Text style={styles.empty}>Photos and videos you exchange appear here.</Text>
        : <View style={styles.grid}>
          {media.map((entry, index) => (
            <Pressable key={entry.address} accessibilityRole="button" accessibilityLabel={`Open ${entry.name ?? entry.mediaType}`} onPress={() => onMedia(media, index)} style={styles.tile}>
              {entry.mediaType.startsWith("image/") ? <Image source={{ uri: entry.uri }} resizeMode="cover" style={styles.tileImage} accessibilityLabel={entry.name ?? entry.mediaType} />
                : <><View style={styles.tileVideo}><VideoTile uri={entry.uri} {...(entry.name === undefined ? {} : { name: entry.name })} /></View>
                  <View pointerEvents="none" style={styles.tilePlay}><Ionicons name="play" size={20} color="#fff" /></View></>}
            </Pressable>
          ))}
        </View>}
      <Text style={styles.section}>DOCUMENTS</Text>
      {documents.length === 0 ? <Text style={styles.empty}>Files you exchange appear here.</Text>
        : <View style={styles.group}>
          {documents.map((entry, index) => <Row key={entry.address} icon="document-outline" label={entry.name ?? entry.mediaType} detail={entry.name === undefined ? undefined : entry.mediaType} onPress={() => onMedia(documents, index)} />)}
        </View>}
      <Text style={styles.section}>ADVANCED</Text>
      <View style={styles.group}>
        <Row icon="hardware-chip-outline" label="Machine details" detail="For support and power users" onPress={() => onContent({ kind: "state" })} />
      </View>
    </ScrollView>
  )
}

const Row = ({ icon, label, detail, live = false, onPress, onStop }: Readonly<{ icon: keyof typeof Ionicons.glyphMap; label: string; detail?: string; live?: boolean; onPress?(): void; onStop?(): void }>) => (
  <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={onPress === undefined} onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
    <View style={styles.rowGlyph}><Ionicons name={icon} size={18} color={color.accent} />{live && <View style={styles.rowLive} />}</View>
    <View style={styles.rowWords}>
      <Text numberOfLines={1} style={styles.rowLabel}>{label}</Text>
      {detail !== undefined && <Text numberOfLines={1} style={styles.rowDetail}>{detail}</Text>}
    </View>
    {onStop !== undefined && <Pressable accessibilityRole="button" accessibilityLabel={`Stop ${label}`} hitSlop={8} onPress={onStop} style={styles.rowStop}><Ionicons name="stop" size={12} color={color.danger} /></Pressable>}
    {onPress !== undefined && <Ionicons name="chevron-forward" size={15} color={color.inkFaint} />}
  </Pressable>
)

const styles = themedStyles(() => ({
  rowStop: { width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.border, backgroundColor: color.surface },
  scroll: { flex: 1 },
  body: { padding: 14, gap: 8, paddingBottom: 40 },
  identity: { alignItems: "center", gap: 4, paddingVertical: 10 },
  avatar: { width: 64, height: 64, borderRadius: 32, backgroundColor: color.bubbleOut, alignItems: "center", justifyContent: "center" },
  avatarText: { color: color.bubbleOutInk, fontSize: 26, fontWeight: "700" },
  name: { color: color.ink, fontSize: 17, fontWeight: "700", marginTop: 4 },
  subtitle: { color: color.inkMuted, fontSize: 12 },
  section: { color: color.inkSection, fontSize: 10, fontWeight: "700", letterSpacing: 0.8, paddingTop: 10, paddingHorizontal: 4 },
  group: { backgroundColor: color.surface, borderRadius: 12, borderWidth: 1, borderColor: color.border, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 10 },
  rowPressed: { backgroundColor: color.fill },
  rowGlyph: { width: 32, height: 32, borderRadius: 8, backgroundColor: color.accentSoft, alignItems: "center", justifyContent: "center" },
  rowLive: { position: "absolute", top: -3, right: -3, width: 10, height: 10, borderRadius: 5, backgroundColor: color.okDot, borderWidth: 2, borderColor: color.surface },
  rowWords: { flex: 1, minWidth: 0, gap: 1 },
  rowLabel: { color: color.ink, fontSize: 14 },
  rowDetail: { color: color.inkMuted, fontSize: 12 },
  empty: { color: color.inkMuted, fontSize: 12, paddingHorizontal: 4, paddingVertical: 4 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 3 },
  tile: { width: TILE, height: TILE, borderRadius: 8, overflow: "hidden", backgroundColor: color.fill },
  tileImage: { width: "100%", height: "100%" },
  tileVideo: { width: "100%", height: "100%", backgroundColor: color.mediaGround },
  tilePlay: { ...(StyleSheet.absoluteFill as object), alignItems: "center", justifyContent: "center" },
}))
