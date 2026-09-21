import { Ionicons } from "@expo/vector-icons"
import { Pressable, Text, View } from "react-native"
import { ChatPane } from "./chat-pane.tsx"
import { sessionStanding } from "./feed-rows.ts"
import { color, themedStyles } from "./theme"
import { useMachine } from "./use-machine.ts"
import type { DockContent } from "./presentation-types.ts"

/** A session's own pane, through the shared conversation projection. A call reads as its transcript. A task, and the
 * chat's own line, read as their work: what was said, and between it a line per thing done, under a header that
 * says how the session stands and holds the one Stop, the same road the composer's Stop takes. */
export function SessionPane({ server, sessid, onContent }: Readonly<{ server: string; sessid: string; onContent(content: DockContent): void }>) {
  const machine = useMachine(server, sessid)
  const session = machine.sessions.find(held => held.sessid === sessid)
  const works = session !== undefined && session.kind !== "voice"
  const open = session !== undefined && session.status !== "terminal"
  return (
    <View style={styles.pane}>
      {works && <View style={styles.header}>
        <View style={styles.words}>
          <Text numberOfLines={2} style={styles.title}>{session.kind === "chat" ? "Chat" : session.title ?? session.name}</Text>
          <Text numberOfLines={1} style={styles.standing}>{sessionStanding(session)}</Text>
        </View>
        {open && (session.kind === "task" || session.busy) && <Pressable accessibilityRole="button" accessibilityLabel={session.kind === "task" ? "Stop this task" : "Stop"}
          disabled={machine.control !== undefined} accessibilityState={{ disabled: machine.control !== undefined }} onPress={() => { void machine.interrupt(session.kind === "chat" ? undefined : session.sessid) }} style={styles.stop}>
          <Ionicons name="stop" size={13} color={color.danger} />
          <Text style={styles.stopText}>{machine.control === "stop" ? "Stopping…" : "Stop"}</Text>
        </Pressable>}
      </View>}
      <ChatPane machine={machine} readOnly stream={works} spoken={session?.kind === "voice"} session={sessid}
        onMedia={(entries, index) => onContent({ kind: "media", entries, index })}
        onScreen={address => onContent({ kind: "screen", address, server })}
        onSession={sessid => onContent({ kind: "session", sessid, server })} />
    </View>
  )
}

const styles = themedStyles(() => ({
  pane: { flex: 1, minWidth: 0 },
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: color.border },
  words: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: color.ink, fontSize: 13.5, fontWeight: "600", lineHeight: 18 },
  standing: { color: color.inkMuted, fontSize: 12, lineHeight: 16 },
  stop: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 14, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface },
  stopText: { color: color.danger, fontSize: 12.5, fontWeight: "600" },
}))
