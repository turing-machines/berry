import { StatusBar } from "expo-status-bar"
import { useEffect, useRef, useState } from "react"
import { KeyboardAvoidingView, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from "react-native"
import type { WireMessage } from "../../server/wire.ts"
import { useMachine } from "./src/use-machine.ts"

const DEFAULT_URL = "http://localhost:8787"

const Message = ({ message }: Readonly<{ message: WireMessage }>) => (
  <View style={[styles.message, message.role === "user" ? styles.user : styles.machine]}>
    <Text style={styles.role}>{message.role}</Text>
    {message.content === "" ? null : <Text selectable style={styles.content}>{message.content}</Text>}
    {message.role !== "assistant" ? null : (message.calls ?? []).map((call) => (
      <View key={call.id} style={styles.call}>
        <Text selectable style={styles.code}>{`${call.tool} ${JSON.stringify(call.args)}`}</Text>
      </View>
    ))}
    {message.role !== "tool" ? null : <Text selectable style={styles.muted}>{`${message.call} → ${message.value}`}</Text>}
  </View>
)

export default function App() {
  const machine = useMachine(DEFAULT_URL)
  const [draft, setDraft] = useState("")
  const scroll = useRef<ScrollView>(null)

  useEffect(() => {
    scroll.current?.scrollToEnd({ animated: true })
  }, [machine.context?.messages.length])

  const send = (): void => {
    const text = draft.trim()
    if (text === "" || machine.busy) return
    setDraft("")
    void machine.send(text)
  }

  return (
    <SafeAreaView style={styles.page}>
      <StatusBar style="light" />
      <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>Berry</Text>
            <Text selectable style={styles.address}>{machine.head}</Text>
          </View>
          <View style={styles.statusRow}>
            <View style={[styles.dot, machine.live ? styles.live : styles.offline]} />
            <Text style={styles.status}>{machine.busy ? "thinking" : machine.terminal ? "stopped" : "ready"}</Text>
            {!machine.busy ? null : (
              <Pressable accessibilityRole="button" onPress={() => void machine.interrupt()} style={styles.smallButton}>
                <Text style={styles.smallButtonText}>interrupt</Text>
              </Pressable>
            )}
            {machine.busy || machine.terminal ? null : (
              <Pressable accessibilityRole="button" onPress={() => void machine.resume()} style={styles.smallButton}>
                <Text style={styles.smallButtonText}>resume</Text>
              </Pressable>
            )}
          </View>
        </View>

        <ScrollView ref={scroll} contentContainerStyle={styles.feed}>
          {machine.context === undefined ? <Text style={styles.muted}>Loading machine context…</Text> : (
            <>
              <View style={styles.system}>
                <Text style={styles.role}>system</Text>
                <Text selectable style={styles.content}>{machine.context.system}</Text>
                {machine.context.argument === undefined ? null : (
                  <Text selectable style={styles.code}>{`---\n${JSON.stringify(machine.context.argument, null, 2)}`}</Text>
                )}
                <Text selectable style={styles.code}>{`tools ${machine.context.tools.map((tool) => tool.name).join(" ")}\naddresses\n${machine.context.addresses.join("\n")}`}</Text>
              </View>
              {machine.context.messages.map((message, index) => <Message key={index} message={message} />)}
            </>
          )}
          {machine.error === undefined ? null : <Text selectable style={styles.error}>{machine.error}</Text>}
        </ScrollView>

        <View style={styles.composer}>
          <TextInput
            accessibilityLabel="Message"
            editable={!machine.busy}
            multiline
            onChangeText={setDraft}
            onSubmitEditing={send}
            placeholder="Message the machine"
            placeholderTextColor="#77808f"
            style={styles.input}
            value={draft}
          />
          <Pressable accessibilityRole="button" disabled={draft.trim() === "" || machine.busy} onPress={send} style={styles.send}>
            <Text style={styles.sendText}>Send</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#0b0d10" },
  header: { minHeight: 72, paddingHorizontal: 22, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: "#242932", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 18 },
  title: { color: "#f4f6f8", fontSize: 20, fontWeight: "700", letterSpacing: 0.4 },
  address: { color: "#77808f", fontFamily: Platform.select({ web: "ui-monospace, monospace", default: "monospace" }), fontSize: 11, marginTop: 3, maxWidth: 430 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  live: { backgroundColor: "#54d18c" },
  offline: { backgroundColor: "#667080" },
  status: { color: "#aeb6c2", fontSize: 12 },
  feed: { width: "100%", maxWidth: 860, alignSelf: "center", paddingHorizontal: 20, paddingVertical: 26, gap: 14 },
  message: { borderRadius: 15, paddingHorizontal: 16, paddingVertical: 13, maxWidth: "88%", gap: 7 },
  user: { alignSelf: "flex-end", backgroundColor: "#22314a" },
  machine: { alignSelf: "flex-start", backgroundColor: "#171a20", borderWidth: 1, borderColor: "#262b34" },
  system: { backgroundColor: "#111419", borderWidth: 1, borderColor: "#242932", borderRadius: 12, padding: 15, gap: 7 },
  role: { color: "#7f8b9b", textTransform: "uppercase", letterSpacing: 1.2, fontSize: 10, fontWeight: "700" },
  content: { color: "#e6e9ed", fontSize: 15, lineHeight: 22 },
  code: { color: "#b9c7dc", fontFamily: Platform.select({ web: "ui-monospace, monospace", default: "monospace" }), fontSize: 12, lineHeight: 18 },
  call: { backgroundColor: "#0d1015", borderRadius: 8, padding: 10 },
  muted: { color: "#77808f", fontSize: 12 },
  error: { color: "#ff8585", backgroundColor: "#31191d", borderRadius: 8, padding: 12 },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 10, width: "100%", maxWidth: 860, alignSelf: "center", paddingHorizontal: 20, paddingTop: 10, paddingBottom: 18 },
  input: { flex: 1, minHeight: 48, maxHeight: 160, borderWidth: 1, borderColor: "#303641", backgroundColor: "#14171c", color: "#f4f6f8", borderRadius: 13, paddingHorizontal: 15, paddingVertical: 12, fontSize: 15 },
  send: { height: 48, justifyContent: "center", paddingHorizontal: 19, borderRadius: 13, backgroundColor: "#e7ebf1" },
  sendText: { color: "#101318", fontWeight: "700" },
  smallButton: { borderWidth: 1, borderColor: "#444b58", borderRadius: 7, paddingHorizontal: 9, paddingVertical: 5 },
  smallButtonText: { color: "#c6ccd5", fontSize: 11 },
})
