import * as DocumentPicker from "expo-document-picker"
import { StatusBar } from "expo-status-bar"
import { useEffect, useRef, useState } from "react"
import { Image, KeyboardAvoidingView, Linking, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from "react-native"
import type { WireInputPart, WireMessage, WirePart } from "../../server/wire.ts"
import { useMachine } from "./src/use-machine.ts"

const DEFAULT_URL = "http://localhost:8787"

type Attachment = Readonly<{ name: string; mediaType: string; data: string }>

const encodeBase64 = (data: ArrayBuffer): string => {
  const bytes = new Uint8Array(data)
  let binary = ""
  for (let at = 0; at < bytes.length; at += 1) binary += String.fromCharCode(bytes[at] as number)
  return globalThis.btoa(binary)
}

const Part = ({ part, source }: Readonly<{ part: WirePart; source(address: string): string }>) => {
  if (part.kind === "text") return part.text === "" ? null : <Text selectable style={styles.content}>{part.text}</Text>
  const uri = source(part.address)
  if (part.mediaType.startsWith("image/")) return <Image accessibilityLabel={part.mediaType} resizeMode="contain" source={{ uri }} style={styles.image} />
  return (
    <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(uri)} style={styles.data}>
      <Text style={styles.dataType}>{part.mediaType}</Text>
      <Text numberOfLines={1} selectable style={styles.muted}>{part.address}</Text>
    </Pressable>
  )
}

const Message = ({ message, source }: Readonly<{ message: WireMessage; source(address: string): string }>) => (
  <View style={[styles.message, message.role === "user" ? styles.user : styles.machine]}>
    <Text style={styles.role}>{message.role}</Text>
    {message.content.map((part, index) => <Part key={index} part={part} source={source} />)}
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
  const [attachments, setAttachments] = useState<readonly Attachment[]>([])
  const scroll = useRef<ScrollView>(null)

  useEffect(() => {
    scroll.current?.scrollToEnd({ animated: true })
  }, [machine.context?.messages.length])

  const send = (): void => {
    const text = draft.trim()
    if ((text === "" && attachments.length === 0) || machine.busy) return
    const content: WireInputPart[] = [
      ...(text === "" ? [] : [{ kind: "text" as const, text }]),
      ...attachments.map((attachment) => ({ kind: "data" as const, data: attachment.data, mediaType: attachment.mediaType })),
    ]
    setDraft("")
    setAttachments([])
    void machine.send(content)
  }

  const attach = async (): Promise<void> => {
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true, type: "*/*" })
    if (picked.canceled) return
    const next = await Promise.all(picked.assets.map(async (asset): Promise<Attachment> => ({
      name: asset.name,
      mediaType: asset.mimeType?.toLowerCase() ?? "application/octet-stream",
      data: encodeBase64(await (await fetch(asset.uri)).arrayBuffer()),
    })))
    setAttachments((held) => [...held, ...next])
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
              {machine.context.messages.map((message, index) => <Message key={index} message={message} source={machine.data} />)}
            </>
          )}
          {machine.error === undefined ? null : <Text selectable style={styles.error}>{machine.error}</Text>}
        </ScrollView>

        <View style={styles.composer}>
          <Pressable accessibilityLabel="Attach files" accessibilityRole="button" disabled={machine.busy} onPress={() => void attach()} style={styles.attach}>
            <Text style={styles.attachText}>+</Text>
          </Pressable>
          <View style={styles.composeBody}>
            {attachments.length === 0 ? null : (
              <View style={styles.attachments}>
                {attachments.map((attachment, index) => (
                  <Pressable key={`${attachment.name}:${index}`} onPress={() => setAttachments((held) => held.filter((_, at) => at !== index))} style={styles.attachment}>
                    <Text numberOfLines={1} style={styles.attachmentText}>{attachment.name}</Text>
                    <Text style={styles.remove}>×</Text>
                  </Pressable>
                ))}
              </View>
            )}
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
          </View>
          <Pressable accessibilityRole="button" disabled={(draft.trim() === "" && attachments.length === 0) || machine.busy} onPress={send} style={styles.send}>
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
  image: { width: 360, maxWidth: "100%", height: 260, borderRadius: 10, backgroundColor: "#0d1015" },
  data: { minWidth: 240, backgroundColor: "#0d1015", borderRadius: 9, padding: 11, gap: 4 },
  dataType: { color: "#d7dee8", fontSize: 13, fontWeight: "600" },
  code: { color: "#b9c7dc", fontFamily: Platform.select({ web: "ui-monospace, monospace", default: "monospace" }), fontSize: 12, lineHeight: 18 },
  call: { backgroundColor: "#0d1015", borderRadius: 8, padding: 10 },
  muted: { color: "#77808f", fontSize: 12 },
  error: { color: "#ff8585", backgroundColor: "#31191d", borderRadius: 8, padding: 12 },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 10, width: "100%", maxWidth: 860, alignSelf: "center", paddingHorizontal: 20, paddingTop: 10, paddingBottom: 18 },
  composeBody: { flex: 1, gap: 7 },
  input: { minHeight: 48, maxHeight: 160, borderWidth: 1, borderColor: "#303641", backgroundColor: "#14171c", color: "#f4f6f8", borderRadius: 13, paddingHorizontal: 15, paddingVertical: 12, fontSize: 15 },
  attach: { width: 48, height: 48, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#303641", borderRadius: 13, backgroundColor: "#14171c" },
  attachText: { color: "#d7dee8", fontSize: 25, lineHeight: 27 },
  attachments: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  attachment: { maxWidth: 240, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 9, backgroundColor: "#20252d" },
  attachmentText: { flexShrink: 1, color: "#cdd4de", fontSize: 12 },
  remove: { color: "#8e98a7", fontSize: 16 },
  send: { height: 48, justifyContent: "center", paddingHorizontal: 19, borderRadius: 13, backgroundColor: "#e7ebf1" },
  sendText: { color: "#101318", fontWeight: "700" },
  smallButton: { borderWidth: 1, borderColor: "#444b58", borderRadius: 7, paddingHorizontal: 9, paddingVertical: 5 },
  smallButtonText: { color: "#c6ccd5", fontSize: 11 },
})
