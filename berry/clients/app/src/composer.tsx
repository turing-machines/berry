import { Ionicons } from "@expo/vector-icons"
import * as DocumentPicker from "expo-document-picker"
import { useCallback, useEffect, useRef, useState } from "react"
import { ActivityIndicator, Platform, Pressable, Text, TextInput, View, type TextStyle } from "react-native"
import { ComposerStrip } from "./attachments.tsx"
import { ATTACHMENT_HINT, checkAttachmentSelection, pickAttachments } from "./pick-attachments.ts"
import { usePresentationSnapshot, useWorkspacePresentation } from "./presentation-context.tsx"
import { color, layout, themedStyles } from "./theme"
import { clientEnvironment } from "./client-environment"

/** Layout sizes the input to its words, whoever placed them: a height held in state followed only typing, so an
 * example or a restored draft kept the old height and the web textarea never shrank. */
const fitsWords: TextStyle & Readonly<{ fieldSizing?: "content" }> = Platform.OS === "web" ? { fieldSizing: "content" } : {}

export const Composer = ({ busy, stopping = false, onStop, onHeight }: Readonly<{
  busy: boolean
  stopping?: boolean
  onStop(): Promise<void>
  onHeight(height: number): void
}>) => {
  const store = useWorkspacePresentation()
  const state = usePresentationSnapshot(store)
  const { text: draft, attachments } = state.draft
  const [picking, setPicking] = useState(false)
  const pickerActive = useRef(false)
  const [attachmentError, setAttachmentError] = useState<string>()
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const holdDraft = useCallback((text: string) => {
    if (store) store.draft({ ...store.snapshot().draft, text })
  }, [store])
  const removeAttachment = useCallback((index: number) => {
    if (!store) return
    const held = store.snapshot().draft
    store.draft({ ...held, attachments: held.attachments.filter((_, at) => at !== index) })
  }, [store])

  const attach = useCallback(async () => {
    if (pickerActive.current) return
    const done = store?.begin()
    if (!done || !store) return
    const generation = store.snapshot().generation
    pickerActive.current = true
    setPicking(true)
    setAttachmentError(undefined)
    try {
      const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true, type: "*/*", base64: false })
      if (picked.canceled) return
      const next = await pickAttachments(picked.assets, store.snapshot().draft.attachments, clientEnvironment,
        () => mounted.current && generation === store.snapshot().generation)
      if (mounted.current && generation === store.snapshot().generation) {
        const held = store.snapshot().draft
        checkAttachmentSelection(picked.assets, held.attachments)
        store.draft({ ...held, attachments: [...held.attachments, ...next] })
        await store.flush()
      }
    } catch (error) {
      if (mounted.current) setAttachmentError(error instanceof Error ? error.message : "Could not attach files. Please try again.")
    } finally {
      done()
      pickerActive.current = false
      if (mounted.current) setPicking(false)
    }
  }, [store])

  const submit = useCallback(() => {
    if (pickerActive.current || stopping) return
    store?.enqueue(clientEnvironment.identity(), new Date().toISOString())
  }, [store, stopping])

  const editable = state.ready && !state.locked
  const canSend = editable && !picking && state.outbox.length < 64 && (draft.trim() !== "" || attachments.length > 0)
  // A correction must never hide the person's way to stop ongoing work.
  return (
    <View style={styles.float} onLayout={(event) => onHeight(event.nativeEvent.layout.height)}>
      <View style={styles.card}>
        <ComposerStrip attachments={attachments} onRemove={removeAttachment} />
        <View style={styles.row}>
          <Pressable accessibilityRole="button" accessibilityLabel="Attach files" accessibilityHint={ATTACHMENT_HINT} disabled={!editable || picking} onPress={() => void attach()} style={styles.attach}>
            {picking ? <ActivityIndicator size="small" color={color.inkSecondary} /> : <Ionicons name="add" size={22} color={color.inkSecondary} />}
          </Pressable>
          <TextInput
            accessibilityLabel="Message"
            editable={editable}
            multiline
            onChangeText={holdDraft}
            onKeyPress={(event) => {
              const key = event.nativeEvent as { key?: string; shiftKey?: boolean }
              if (Platform.OS === "web" && key.key === "Enter" && key.shiftKey !== true) {
                event.preventDefault()
                void submit()
              }
            }}
            placeholder="Message berry"
            placeholderTextColor={color.inkFaint}
            style={[styles.input, fitsWords]}
            value={draft}
          />
          {(busy || stopping) && <Pressable accessibilityRole="button" accessibilityLabel={stopping ? "Stopping" : "Stop"} accessibilityState={{ disabled: stopping, busy: stopping }} disabled={stopping} onPress={() => void onStop()} style={[styles.action, styles.stop, stopping && styles.disabled]}>
              {stopping ? <ActivityIndicator size="small" color={color.accentGroundInk} /> : <Ionicons name="stop" size={18} color={color.accentGroundInk} />}
            </Pressable>}
          {(!busy || draft.trim() !== "" || attachments.length > 0) && <Pressable accessibilityRole="button" accessibilityLabel="Send" disabled={!canSend || stopping} onPress={() => void submit()} style={[styles.action, (!canSend || stopping) && styles.disabled]}>
              <Ionicons name="arrow-up" size={20} color={color.onAccent} />
            </Pressable>}
        </View>
        {(picking || attachments.length > 0) && <Text style={styles.hint}>{picking ? "Opening files…" : ATTACHMENT_HINT}</Text>}
        {attachmentError !== undefined && <Text accessibilityRole="alert" style={styles.error}>{attachmentError}</Text>}
      </View>
    </View>
  )
}

const styles = themedStyles(() => ({
  float: { position: "absolute", left: 0, right: 0, bottom: 0, alignItems: "center", paddingHorizontal: 16, paddingBottom: 14, pointerEvents: "box-none" },
  card: { width: "100%", maxWidth: layout.contentMaxWidth, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: 18, paddingHorizontal: 10, paddingVertical: 7, gap: 6, boxShadow: `0 5px 16px ${color.shadowSoft}` },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: { flex: 1, minWidth: 0, minHeight: 44, maxHeight: 148, fontSize: 15, lineHeight: 21, color: color.ink, paddingHorizontal: 8, paddingVertical: 11, backgroundColor: "transparent" },
  attach: { width: 44, height: 44, borderRadius: 22, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  action: { width: 44, height: 44, borderRadius: 22, backgroundColor: color.accent, alignItems: "center", justifyContent: "center" },
  stop: { backgroundColor: color.danger },
  disabled: { opacity: 0.4 },
  hint: { color: color.inkMuted, fontSize: 12, paddingHorizontal: 8, paddingBottom: 3 },
  error: { color: color.danger, fontSize: 13, paddingHorizontal: 8, paddingBottom: 3 },
}))
