import { Ionicons } from "@expo/vector-icons"
import * as DocumentPicker from "expo-document-picker"
import { useCallback, useState } from "react"
import { ActivityIndicator, Platform, Pressable, StyleSheet, TextInput, View } from "react-native"
import type { WireInputPart } from "../../../server/wire.ts"
import { ComposerStrip, type DraftAttachment } from "./attachments.tsx"
import { CoalescedStore } from "./coalesced-store.ts"
import { color, layout } from "./theme.ts"

const INPUT_MIN_HEIGHT = 44
const INPUT_MAX_HEIGHT = 148

const draftStore = new CoalescedStore<string>("berry.draft", (text) => text ?? "", (text) => text)

const encodeBase64 = (data: ArrayBuffer): string => {
  const bytes = new Uint8Array(data)
  let binary = ""
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index] as number)
  return globalThis.btoa(binary)
}

export const Composer = ({ busy, onSend, onStop, onHeight }: Readonly<{
  busy: boolean
  onSend(content: readonly WireInputPart[]): Promise<boolean>
  onStop(): Promise<void>
  onHeight(height: number): void
}>) => {
  const [draft, setDraft] = useState(() => draftStore.held())
  const [attachments, setAttachments] = useState<readonly DraftAttachment[]>([])
  const [inputHeight, setInputHeight] = useState(INPUT_MIN_HEIGHT)
  const [picking, setPicking] = useState(false)

  const holdDraft = useCallback((text: string) => {
    setDraft(text)
    draftStore.save(text)
  }, [])

  const attach = useCallback(async () => {
    setPicking(true)
    try {
      const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true, type: "*/*" })
      if (picked.canceled) return
      const next = await Promise.all(picked.assets.map(async (asset): Promise<DraftAttachment> => ({
        name: asset.name,
        mediaType: asset.mimeType?.toLowerCase() ?? "application/octet-stream",
        data: encodeBase64(await (await fetch(asset.uri)).arrayBuffer()),
      })))
      setAttachments((held) => [...held, ...next])
    } finally {
      setPicking(false)
    }
  }, [])

  const submit = useCallback(async () => {
    const heldDraft = draft
    const text = heldDraft.trim()
    const heldAttachments = attachments
    if (text === "" && attachments.length === 0) return
    const content: WireInputPart[] = [
      ...(text === "" ? [] : [{ kind: "text" as const, text }]),
      ...heldAttachments.map((attachment) => ({ kind: "data" as const, data: attachment.data, mediaType: attachment.mediaType })),
    ]
    holdDraft("")
    setAttachments([])
    setInputHeight(INPUT_MIN_HEIGHT)
    if (await onSend(content)) return
    setDraft((current) => {
      const restored = current === "" ? heldDraft : current
      draftStore.save(restored)
      return restored
    })
    setAttachments((current) => [...heldAttachments, ...current])
  }, [attachments, draft, holdDraft, onSend])

  const canSend = draft.trim() !== "" || attachments.length > 0
  return (
    <View style={styles.float} onLayout={(event) => onHeight(event.nativeEvent.layout.height)}>
      <View style={styles.card}>
        <ComposerStrip attachments={attachments} onRemove={(index) => setAttachments((held) => held.filter((_, at) => at !== index))} />
        <View style={styles.row}>
          <Pressable accessibilityLabel="Attach files" onPress={() => void attach()} style={styles.attach}>
            {picking ? <ActivityIndicator size="small" color={color.inkSecondary} /> : <Ionicons name="add" size={22} color={color.inkSecondary} />}
          </Pressable>
          <TextInput
            accessibilityLabel="Message"
            multiline
            onChangeText={holdDraft}
            onContentSizeChange={(event) => setInputHeight(Math.min(INPUT_MAX_HEIGHT, Math.max(INPUT_MIN_HEIGHT, event.nativeEvent.contentSize.height)))}
            onKeyPress={(event) => {
              const key = event.nativeEvent as { key?: string; shiftKey?: boolean }
              if (Platform.OS === "web" && key.key === "Enter" && key.shiftKey !== true) {
                event.preventDefault()
                void submit()
              }
            }}
            placeholder="Message berry"
            placeholderTextColor={color.inkFaint}
            style={[styles.input, { height: inputHeight }]}
            value={draft}
          />
          {busy && (
            <Pressable accessibilityLabel="Stop" onPress={() => void onStop()} style={[styles.action, styles.stop]}>
              <Ionicons name="stop" size={18} color={color.onAccent} />
            </Pressable>
          )}
          <Pressable accessibilityLabel="Send" disabled={!canSend} onPress={() => void submit()} style={[styles.action, !canSend && styles.disabled]}>
            <Ionicons name="arrow-up" size={20} color={color.onAccent} />
          </Pressable>
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  float: { position: "absolute", left: 0, right: 0, bottom: 0, alignItems: "center", paddingHorizontal: 16, paddingBottom: 14, pointerEvents: "box-none" },
  card: { width: "100%", maxWidth: layout.contentMaxWidth, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: 18, paddingHorizontal: 10, paddingVertical: 7, gap: 6, boxShadow: `0 5px 16px ${color.shadowSoft}` },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: { flex: 1, fontSize: 15, lineHeight: 21, color: color.ink, paddingHorizontal: 8, paddingVertical: 11, backgroundColor: "transparent" },
  attach: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.fill, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  action: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.accent, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  stop: { backgroundColor: color.danger },
  disabled: { opacity: 0.4 },
})
