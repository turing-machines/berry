import { encodeBase64 } from "../../../utils/base64.ts"
import { fileMediaType } from "../../../utils/media.ts"
import { Ionicons } from "@expo/vector-icons"
import * as DocumentPicker from "expo-document-picker"
import { useCallback, useEffect, useRef, useState } from "react"
import { ActivityIndicator, Alert, Platform, Pressable, TextInput, View } from "react-native"
import type { WireInputPart } from "../../../server/wire.ts"
import { ComposerStrip } from "./attachments.tsx"
import type { DraftAttachment } from "./presentation-types.ts"
import { usePresentationSnapshot, useWorkspacePresentation } from "./presentation-context.tsx"
import { color, layout, themedStyles } from "./theme"
import { clientEnvironment } from "./client-environment"

const INPUT_MIN_HEIGHT = 44
const INPUT_MAX_HEIGHT = 148

export const Composer = ({ busy, onSend, onStop, onHeight }: Readonly<{
  busy: boolean
  onSend(content: readonly WireInputPart[]): Promise<boolean>
  onStop(): Promise<void>
  onHeight(height: number): void
}>) => {
  const store = useWorkspacePresentation()
  const state = usePresentationSnapshot(store)
  const { text: draft, attachments } = state.draft
  const [inputHeight, setInputHeight] = useState(INPUT_MIN_HEIGHT)
  const [picking, setPicking] = useState(false)
  const sending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [submitting, setSubmitting] = useState(false)

  const holdDraft = useCallback((text: string) => {
    if (store) store.draft({ ...store.snapshot().draft, text })
  }, [store])

  const attach = useCallback(async () => {
    const done = store?.begin()
    if (!done || !store) return
    const generation = store.snapshot().generation
    setPicking(true)
    try {
      const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true, type: "*/*" })
      if (picked.canceled) return
      const next = await Promise.all(picked.assets.map(async (asset): Promise<DraftAttachment> => {
        try {
          const bytes = new Uint8Array(await clientEnvironment.readFile(asset.uri))
          return { name: asset.name, mediaType: fileMediaType(bytes, asset.name, asset.mimeType), data: encodeBase64(bytes) }
        } finally { clientEnvironment.releaseFile(asset.uri) }
      }))
      if (mounted.current && generation === store.snapshot().generation) {
        const held = store.snapshot().draft
        store.draft({ ...held, attachments: [...held.attachments, ...next] })
        await store.flush()
      }
    } catch (error) {
      Alert.alert("Could not attach files", error instanceof Error ? error.message : "Please try again.")
    } finally {
      done()
      setPicking(false)
    }
  }, [store])

  const submit = useCallback(async () => {
    if (sending.current) return
    if (!store) return
    const heldDraft = draft
    const text = heldDraft.trim()
    const heldAttachments = attachments
    if (text === "" && attachments.length === 0) return
    const done = store.begin()
    if (!done) return
    const generation = store.snapshot().generation
    sending.current = true
    setSubmitting(true)
    const content: WireInputPart[] = [
      ...(text === "" ? [] : [{ kind: "text" as const, text }]),
      ...heldAttachments.map((attachment) => ({ kind: "data" as const, data: attachment.data, mediaType: attachment.mediaType, name: attachment.name })),
    ]
    store.draft({ text: "", attachments: [] })
    setInputHeight(INPUT_MIN_HEIGHT)
    let accepted = false
    try { await store.flush(); accepted = await onSend(content) }
    catch { /* Unacknowledged input returns to the composer, never auto-resends. */ }
    finally {
      if (!accepted && mounted.current && generation === store.snapshot().generation) {
        const current = store.snapshot().draft
        store.draft({ text: current.text || heldDraft, attachments: [...heldAttachments, ...current.attachments] })
        await store.flush().catch(() => {})
      }
      done(); sending.current = false; setSubmitting(false)
    }
  }, [attachments, draft, store, onSend])

  const editable = state.ready && !state.locked
  const canSend = editable && !submitting && (draft.trim() !== "" || attachments.length > 0)
  // While the machine works the one action is Stop; a draft turns it into Send, clearing the draft turns it back.
  const stopping = busy && draft.trim() === "" && attachments.length === 0
  return (
    <View style={styles.float} onLayout={(event) => onHeight(event.nativeEvent.layout.height)}>
      <View style={styles.card}>
        <ComposerStrip attachments={attachments} onRemove={(index) => store?.draft({ text: draft, attachments: attachments.filter((_, at) => at !== index) })} />
        <View style={styles.row}>
          <Pressable accessibilityRole="button" accessibilityLabel="Attach files" disabled={!editable || picking} onPress={() => void attach()} style={styles.attach}>
            {picking ? <ActivityIndicator size="small" color={color.inkSecondary} /> : <Ionicons name="add" size={22} color={color.inkSecondary} />}
          </Pressable>
          <TextInput
            accessibilityLabel="Message"
            editable={editable}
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
          {stopping
            ? <Pressable accessibilityRole="button" accessibilityLabel="Stop" onPress={() => void onStop()} style={[styles.action, styles.stop]}>
              <Ionicons name="stop" size={18} color={color.accentGroundInk} />
            </Pressable>
            : <Pressable accessibilityRole="button" accessibilityLabel="Send" disabled={!canSend} onPress={() => void submit()} style={[styles.action, !canSend && styles.disabled]}>
              <Ionicons name="arrow-up" size={20} color={color.onAccent} />
            </Pressable>}
        </View>
      </View>
    </View>
  )
}

const styles = themedStyles(() => ({
  float: { position: "absolute", left: 0, right: 0, bottom: 0, alignItems: "center", paddingHorizontal: 16, paddingBottom: 14, pointerEvents: "box-none" },
  card: { width: "100%", maxWidth: layout.contentMaxWidth, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: 18, paddingHorizontal: 10, paddingVertical: 7, gap: 6, boxShadow: `0 5px 16px ${color.shadowSoft}` },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: { flex: 1, fontSize: 15, lineHeight: 21, color: color.ink, paddingHorizontal: 8, paddingVertical: 11, backgroundColor: "transparent" },
  attach: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.fill, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  action: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.accent, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  stop: { backgroundColor: color.danger },
  disabled: { opacity: 0.4 },
}))
