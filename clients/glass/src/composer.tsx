import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useRef, useState } from "react"
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputKeyPressEvent,
} from "react-native"

import type { UploadAnswer } from "../../packages/protocol/api"
import { ComposerStrip } from "./attachments"
import type { StagedAttachment } from "./entry"
import { loadDraft, saveDraft } from "./drafts"
import { color, layout } from "../../packages/ui/theme"

/**
 * THE COMPOSER: the draft and nothing else — text plus staged
 * attachments, all glass state until the send. Files arrive by the
 * attach button, paste or drop (web); each uploads immediately through
 * POST /blob, so a staged item is already durable bytes and the send
 * only references them. A failed upload shows its fault on the tile and
 * retries in place; removing a staged item abandons at worst an
 * unreferenced blob. A failed send returns the whole draft — text and
 * attachments alike.
 */
const INPUT_MIN_HEIGHT = 44
const INPUT_MAX_HEIGHT = 148

let stagedSeq = 0

const objectUrlOf = (file: File): string | undefined => {
  const scope = globalThis as { URL?: { createObjectURL?: (source: File) => string } }
  if (typeof scope.URL?.createObjectURL !== "function") return undefined
  try {
    return scope.URL.createObjectURL(file)
  } catch {
    return undefined
  }
}

const revokeObjectUrl = (url: string | undefined): void => {
  if (url === undefined) return
  const scope = globalThis as { URL?: { revokeObjectURL?: (url: string) => void } }
  if (typeof scope.URL?.revokeObjectURL === "function") scope.URL.revokeObjectURL(url)
}

export const Composer = ({
  ready,
  closed,
  busy,
  stopping,
  onSend,
  onStop,
  onDial,
  upload,
  draftKey,
  onHeight,
}: {
  ready: boolean
  closed: boolean
  busy: boolean
  stopping: boolean
  onSend: (text: string, attachments: readonly StagedAttachment[]) => Promise<boolean>
  onStop: () => void
  /** The CALL button (docs/LIVE.md §4 — an app assembly): present
   * only while the shell offers dialing; pressing it asks the machine
   * to open a live line. Absent, no button renders. */
  onDial?: () => void
  upload: (bytes: ArrayBuffer, mediaType: string) => Promise<UploadAnswer>
  /** The draft's home in glass-local memory — the typed words survive a
   * dock swap, a head switch and a reload until the send lands. */
  draftKey?: string
  /** The card floats over the feed; the surface pads its tail by this
   * measured height so no message hides beneath it. */
  onHeight?: (height: number) => void
}) => {
  const [draft, setDraft] = useState(() => (draftKey === undefined ? "" : loadDraft(draftKey)))
  const holdDraft = useCallback(
    (text: string) => {
      setDraft(text)
      if (draftKey !== undefined) saveDraft(draftKey, text)
    },
    [draftKey],
  )
  const [inputHeight, setInputHeight] = useState(INPUT_MIN_HEIGHT)
  const [staged, setStaged] = useState<readonly StagedAttachment[]>([])
  const stagedRef = useRef(staged)
  stagedRef.current = staged

  const beginUpload = useCallback(
    (id: string, file: File) => {
      void (async () => {
        try {
          const bytes = await file.arrayBuffer()
          const mediaType = file.type !== "" ? file.type : "application/octet-stream"
          const answer = await upload(bytes, mediaType)
          setStaged((prior) =>
            prior.map((item) =>
              item.id === id
                ? {
                    ...item,
                    status: "ready",
                    fault: undefined,
                    blob: answer.blob,
                    mediaType: answer.mediaType,
                    size: answer.size,
                    ...(answer.closure === undefined ? {} : { closure: answer.closure }),
                  }
                : item,
            ),
          )
        } catch (cause) {
          setStaged((prior) =>
            prior.map((item) => (item.id === id ? { ...item, status: "failed", fault: cause instanceof Error ? cause.message : String(cause) } : item)),
          )
        }
      })()
    },
    [upload],
  )

  const addFiles = useCallback(
    (files: readonly File[]) => {
      for (const file of files) {
        const id = `staged-${(stagedSeq += 1)}`
        const mediaType = file.type !== "" ? file.type : "application/octet-stream"
        const kind = mediaType.split("/")[0]
        const previewUrl = kind === "image" || kind === "video" ? objectUrlOf(file) : undefined
        setStaged((prior) => [
          ...prior,
          {
            id,
            name: file.name !== "" ? file.name : "attachment",
            mediaType,
            size: file.size,
            status: "uploading",
            ...(previewUrl === undefined ? {} : { previewUrl }),
            file,
          },
        ])
        beginUpload(id, file)
      }
    },
    [beginUpload],
  )

  const removeStaged = useCallback((id: string) => {
    setStaged((prior) => {
      const dropped = prior.find((item) => item.id === id)
      revokeObjectUrl(dropped?.previewUrl)
      return prior.filter((item) => item.id !== id)
    })
  }, [])

  const clearStaged = useCallback(() => {
    setStaged((prior) => {
      for (const item of prior) revokeObjectUrl(item.previewUrl)
      return []
    })
  }, [])

  const retryStaged = useCallback(
    (id: string) => {
      const item = stagedRef.current.find((candidate) => candidate.id === id)
      if (item === undefined || !(item.file instanceof File)) return
      setStaged((prior) => prior.map((candidate) => (candidate.id === id ? { ...candidate, status: "uploading", fault: undefined } : candidate)))
      beginUpload(id, item.file)
    },
    [beginUpload],
  )

  const pick = useCallback(() => {
    const doc = (globalThis as { document?: Document }).document
    if (doc === undefined) return
    const input = doc.createElement("input")
    input.type = "file"
    input.multiple = true
    input.onchange = () => addFiles(Array.from(input.files ?? []))
    input.click()
  }, [addFiles])

  // Paste and drop land files into the draft anywhere on the page (web).
  useEffect(() => {
    if (Platform.OS !== "web" || closed) return
    const doc = (globalThis as { document?: Document }).document
    if (doc === undefined) return
    const onPaste = (event: Event): void => {
      const files = (event as ClipboardEvent).clipboardData?.files
      if (files !== undefined && files.length > 0) addFiles(Array.from(files))
    }
    const onDrop = (event: Event): void => {
      const transfer = (event as DragEvent).dataTransfer
      event.preventDefault()
      if (transfer !== null && transfer.files.length > 0) addFiles(Array.from(transfer.files))
    }
    const onDragOver = (event: Event): void => event.preventDefault()
    doc.addEventListener("paste", onPaste)
    doc.addEventListener("drop", onDrop)
    doc.addEventListener("dragover", onDragOver)
    return () => {
      doc.removeEventListener("paste", onPaste)
      doc.removeEventListener("drop", onDrop)
      doc.removeEventListener("dragover", onDragOver)
    }
  }, [addFiles, closed])

  const submit = useCallback(async () => {
    const text = draft
    const attachments = stagedRef.current
    if (attachments.some((item) => item.status !== "ready")) return
    holdDraft("")
    setInputHeight(INPUT_MIN_HEIGHT)
    setStaged([])
    if (!(await onSend(text, attachments))) {
      // a failed send returns the whole draft — text and attachments
      // alike — without stomping what the user typed or staged meanwhile
      setDraft((current) => {
        const kept = current === "" ? text : current
        if (draftKey !== undefined) saveDraft(draftKey, kept)
        return kept
      })
      setStaged((current) => {
        const held = new Set(current.map((item) => item.id))
        return [...attachments.filter((item) => !held.has(item.id)), ...current]
      })
      return
    }
    // Accepted: the machine serves the queued send whole (§7.4) — the
    // record's bytes render it now, so the local previews retire here.
    for (const item of attachments) revokeObjectUrl(item.previewUrl)
  }, [draft, draftKey, holdDraft, onSend])

  // Enter sends, Shift+Enter breaks the line (web); native keyboards keep
  // the return key as a line break in a multiline field.
  const onKeyPress = useCallback(
    (event: TextInputKeyPressEvent) => {
      if (Platform.OS !== "web") return
      const native = event.nativeEvent as { key: string; shiftKey?: boolean }
      if (native.key === "Enter" && native.shiftKey !== true) {
        event.preventDefault?.()
        void submit()
      }
    },
    [submit],
  )

  if (closed) {
    return (
      <View style={styles.float} onLayout={(event) => onHeight?.(event.nativeEvent.layout.height)}>
        <View style={styles.card}>
          <Text style={styles.closedText}>This head is closed.</Text>
        </View>
      </View>
    )
  }

  const hasContent = draft.trim() !== "" || staged.length > 0
  const uploading = staged.some((item) => item.status === "uploading")
  const failed = staged.some((item) => item.status === "failed")
  const stopMode = busy && !hasContent
  const canSend = ready && hasContent && !uploading && !failed

  return (
    <View style={styles.float} onLayout={(event) => onHeight?.(event.nativeEvent.layout.height)}>
      <View style={styles.card}>
        <ComposerStrip staged={staged} onRemove={removeStaged} onRetry={retryStaged} onClear={clearStaged} />
        <View style={styles.composerRow}>
          {Platform.OS === "web" && (
            <Pressable accessibilityLabel="Attach files" style={[styles.attachButton, !ready && styles.actionDisabled]} onPress={pick} disabled={!ready}>
              <Ionicons name="add" size={22} color={color.inkSecondary} />
            </Pressable>
          )}
          {Platform.OS === "web" && onDial !== undefined && (
            <Pressable accessibilityLabel="Start a call" style={[styles.attachButton, !ready && styles.actionDisabled]} onPress={onDial} disabled={!ready}>
              <Ionicons name="call-outline" size={19} color={color.inkSecondary} />
            </Pressable>
          )}
          <TextInput
            style={[styles.input, { height: inputHeight }]}
            value={draft}
            onChangeText={(text) => {
              holdDraft(text)
              if (text === "") setInputHeight(INPUT_MIN_HEIGHT)
            }}
            onKeyPress={onKeyPress}
            onContentSizeChange={(event) => {
              const content = event.nativeEvent.contentSize.height
              setInputHeight(Math.min(INPUT_MAX_HEIGHT, Math.max(INPUT_MIN_HEIGHT, content)))
            }}
            multiline
            placeholder={ready ? "Message berry" : "Waiting for the server…"}
            placeholderTextColor={color.inkFaint}
            editable={ready}
          />
          {stopMode ? (
            <Pressable accessibilityLabel="Stop" style={[styles.actionButton, styles.stopAction]} onPress={onStop} disabled={stopping}>
              {stopping ? <ActivityIndicator size="small" color={color.onAccent} /> : <Ionicons name="stop" size={18} color={color.onAccent} />}
            </Pressable>
          ) : (
            <Pressable
              accessibilityLabel="Send"
              style={[styles.actionButton, !canSend && styles.actionDisabled]}
              onPress={() => void submit()}
              disabled={!canSend}
            >
              {uploading ? <ActivityIndicator size="small" color={color.onAccent} /> : <Ionicons name="arrow-up" size={20} color={color.onAccent} />}
            </Pressable>
          )}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  /** The composer FLOATS: no bar, no ground — the feed scrolls
   * beneath, and the card is the field (one chrome, not two). */
  float: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    paddingHorizontal: 16,
    paddingBottom: 14,
    pointerEvents: "box-none", // in the STYLE — the prop is deprecated on the web
  },
  card: {
    width: "100%",
    maxWidth: layout.contentMaxWidth,
    backgroundColor: color.surface,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 18,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 6,
    // A SOFT lift: the sky-following shadowSoft (pale slate on light,
    // true dark on dark, alpha in the token) — pure black read dirty
    // at any opacity, `elevation` doubled the shadow on the web until
    // it died, and the shadow* props died deprecated after it.
    boxShadow: `0 5px 16px ${color.shadowSoft}`,
  },
  composerRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
  },
  closedText: {
    paddingHorizontal: 8,
    paddingVertical: 8,
    color: color.inkMuted,
    fontSize: 14,
  },
  input: {
    flex: 1,
    fontSize: 15,
    lineHeight: 21,
    color: color.ink,
    paddingHorizontal: 8,
    paddingVertical: 11,
    backgroundColor: "transparent",
  },
  attachButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: color.fill,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  actionButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: color.accent,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  stopAction: { backgroundColor: color.danger },
  actionDisabled: { opacity: 0.4 },
})
