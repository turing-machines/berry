import { useState } from "react"
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import type { Palette } from "./theme.ts"

/** The composer: a growing input and one send act. Enter sends on web;
 * the button sends everywhere. Disabled speech goes nowhere — a closed
 * machine's composer says so instead of pretending. */
export const Composer = ({
  palette,
  closed,
  onSend,
}: {
  palette: Palette
  closed: boolean
  onSend: (text: string) => Promise<boolean>
}) => {
  const [draft, setDraft] = useState("")
  const [height, setHeight] = useState(44)

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (text === "" || closed) return
    if (await onSend(text)) setDraft("")
  }

  if (closed) {
    return (
      <View style={[styles.bar, { borderColor: palette.border }]}>
        <Text style={{ color: palette.dim, padding: 12, fontSize: 13 }}>
          closed — the trace stays readable but takes no input
        </Text>
      </View>
    )
  }

  return (
    <View style={[styles.bar, { borderColor: palette.border }]}>
      <TextInput
        multiline
        value={draft}
        onChangeText={setDraft}
        placeholder="write to the machine"
        placeholderTextColor={palette.dim}
        onContentSizeChange={(event) => setHeight(Math.min(148, Math.max(44, event.nativeEvent.contentSize.height + 20)))}
        onKeyPress={(event) => {
          const key = event.nativeEvent as { key?: string; shiftKey?: boolean }
          if (Platform.OS === "web" && key.key === "Enter" && key.shiftKey !== true) {
            event.preventDefault()
            void send()
          }
        }}
        style={[styles.input, { color: palette.text, height, backgroundColor: palette.panel, borderColor: palette.border }]}
      />
      <Pressable
        onPress={() => void send()}
        style={({ pressed }) => [styles.send, { backgroundColor: palette.accent, opacity: pressed ? 0.8 : 1 }]}
      >
        <Text style={{ color: palette.accentText, fontWeight: "600" }}>Send</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "flex-end", gap: 8, padding: 10, borderTopWidth: 1 },
  input: { flex: 1, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  send: { borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12 },
})
