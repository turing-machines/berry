import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useRef, useState } from "react"
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import type { BlobReceipt } from "../../../server/wire.ts"
import type { MediaRef } from "./api.ts"
import { ComposerStrip, type StagedAttachment } from "./attachments.tsx"
import { CoalescedStore } from "./coalesced-store.ts"
import { documentOf } from "./dom.ts"
import { color, layout } from "./theme.ts"

/**
 * THE COMPOSER, the legacy's card: the draft and nothing else — text
 * plus staged attachments, all client state until the send. The card
 * FLOATS: no bar, no ground — the feed scrolls beneath, and the card
 * IS the field (one chrome, not two), reporting its measured height so
 * the surface pads its tail and no message hides beneath it. Files
 * arrive by the attach button, paste or drop (web); each uploads the
 * moment it is added through POST /blob, so a staged item is already
 * durable bytes and the send only references it. A failed send returns
 * the whole draft; the typed words survive a reload until the send
 * commits.
 */
const INPUT_MIN_HEIGHT = 44
const INPUT_MAX_HEIGHT = 148
/** The draft's home in client memory — the one coalesced store, the text
 * as itself; the shell flushes it empty when the record line rebinds (a
 * draft references nobody's record, but a reset machine should not wake
 * wearing yesterday's words). */
export const draftStore = new CoalescedStore<string>("berry/draft", (text) => text ?? "", (text) => text)
const web = Platform.OS === "web"

const objectUrlOf = (file: File): string | undefined => {
  const scope = globalThis as { URL?: { createObjectURL?: (source: File) => string } }
  try {
    return typeof scope.URL?.createObjectURL === "function" ? scope.URL.createObjectURL(file) : undefined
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
  closed,
  busy,
  onSend,
  onStop,
  upload,
  onHeight,
}: {
  closed: boolean
  /** the machine has a runnable cycle — the action button turns into the stop */
  busy: boolean
  onSend: (text: string, attachments: readonly MediaRef[]) => Promise<boolean>
  /** the console interrupt: cut the running turn */
  onStop: () => Promise<void>
  upload: (payload: Blob, mediaType: string) => Promise<BlobReceipt>
  /** The card floats over the feed; the surface pads its tail by this
   * measured height so no message hides beneath it. */
  onHeight: (height: number) => void
}) => {
  const [draft, setDraft] = useState(() => draftStore.held())
  const holdDraft = useCallback((text: string) => {
    setDraft(text)
    draftStore.save(text)
  }, [])
  const [inputHeight, setInputHeight] = useState(INPUT_MIN_HEIGHT)
  const [staged, setStaged] = useState<readonly StagedAttachment[]>([])
  const stagedSequence = useRef(0)
  const [stopping, setStopping] = useState(false)
  const stagedRef = useRef(staged)
  stagedRef.current = staged

  const beginUpload = useCallback(
    (id: string, file: File, mediaType: string) => {
      void (async () => {
        try {
          const receipt = await upload(file, mediaType)
          setStaged((prior) =>
            prior.map((item) => (item.id === id ? { ...item, status: "ready", fault: undefined, descriptor: receipt.descriptor, size: receipt.size } : item)),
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
        stagedSequence.current += 1
        const id = `staged-${stagedSequence.current}`
        // the media type is the sender's stated value: the browser's word, or
        // octet-stream when it has none — written here once, never re-guessed
        const mediaType = file.type !== "" ? file.type : "application/octet-stream"
        const family = mediaType.split("/")[0]
        const previewUrl = family === "image" || family === "video" ? objectUrlOf(file) : undefined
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
        beginUpload(id, file, mediaType)
      }
    },
    [beginUpload],
  )

  const removeStaged = useCallback((id: string) => {
    setStaged((prior) => {
      revokeObjectUrl(prior.find((item) => item.id === id)?.previewUrl)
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
      const item = stagedRef.current.find((held) => held.id === id)
      if (item === undefined || !(item.file instanceof File)) return
      setStaged((prior) => prior.map((held) => (held.id === id ? { ...held, status: "uploading", fault: undefined } : held)))
      beginUpload(id, item.file, item.mediaType)
    },
    [beginUpload],
  )

  const pick = useCallback(() => {
    const doc = documentOf()
    if (doc === undefined) return
    const input = doc.createElement("input")
    input.type = "file"
    input.multiple = true
    input.onchange = () => addFiles(Array.from(input.files ?? []))
    input.click()
  }, [addFiles])

  // paste and drop commit files into the draft anywhere on the page (web)
  useEffect(() => {
    if (!web || closed) return
    const doc = documentOf()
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
    if (busy) return
    const text = draft.trim()
    const attachments = stagedRef.current
    if (attachments.some((item) => item.status !== "ready")) return
    if (text === "" && attachments.length === 0) return
    holdDraft("")
    setInputHeight(INPUT_MIN_HEIGHT)
    setStaged([])
    const refs = attachments
      .filter((item): item is StagedAttachment & { descriptor: string } => item.descriptor !== undefined)
      .map((item) => ({ block: item.descriptor, name: item.name }))
    if (!(await onSend(text, refs))) {
      // a failed send returns the whole draft — text and attachments
      // alike — without stomping what was typed or staged meanwhile
      setDraft((current) => {
        const kept = current === "" ? text : current
        draftStore.save(kept)
        return kept
      })
      setStaged((current) => {
        const held = new Set(current.map((item) => item.id))
        return [...attachments.filter((item) => !held.has(item.id)), ...current]
      })
      return
    }
    // accepted: the record's own bytes render the send now — the local
    // previews retire here
    for (const item of attachments) revokeObjectUrl(item.previewUrl)
  }, [busy, draft, holdDraft, onSend])

  if (closed) {
    return (
      <View style={styles.float} onLayout={(event) => onHeight(event.nativeEvent.layout.height)}>
        <View style={styles.card}>
          <Text style={styles.closedText}>closed — the trace stays readable but takes no input</Text>
        </View>
      </View>
    )
  }

  const hasContent = draft.trim() !== "" || staged.length > 0
  const uploading = staged.some((item) => item.status === "uploading")
  const failed = staged.some((item) => item.status === "failed")
  // A draft is inert client state. It cannot hide the control that owns the
  // live run; it remains in the field and can be sent after the run drains.
  const stopMode = busy
  const canSend = hasContent && !uploading && !failed

  return (
    <View style={styles.float} onLayout={(event) => onHeight(event.nativeEvent.layout.height)}>
      <View style={styles.card}>
        <ComposerStrip staged={staged} onRemove={removeStaged} onRetry={retryStaged} onClear={clearStaged} />
        <View style={styles.composerRow}>
          {web && (
            <Pressable accessibilityLabel="Attach files" style={styles.attachButton} onPress={pick}>
              <Ionicons name="add" size={22} color={color.inkSecondary} />
            </Pressable>
          )}
          <TextInput
            style={[styles.input, { height: inputHeight }]}
            value={draft}
            onChangeText={(text) => {
              holdDraft(text)
              if (text === "") setInputHeight(INPUT_MIN_HEIGHT)
            }}
            onKeyPress={(event) => {
              const key = event.nativeEvent as { key?: string; shiftKey?: boolean }
              if (web && !busy && key.key === "Enter" && key.shiftKey !== true) {
                event.preventDefault()
                void submit()
              }
            }}
            onContentSizeChange={(event) => {
              // contentSize already includes padding; adding to it loops
              // the field up to the cap
              const content = event.nativeEvent.contentSize.height
              setInputHeight(Math.min(INPUT_MAX_HEIGHT, Math.max(INPUT_MIN_HEIGHT, content)))
            }}
            multiline
            placeholder="Message berry"
            placeholderTextColor={color.inkFaint}
          />
          {stopMode ? (
            <Pressable
              accessibilityLabel="Stop"
              style={[styles.actionButton, styles.stopAction]}
              onPress={() => {
                setStopping(true)
                void (async () => {
                  try {
                    await onStop()
                  } finally {
                    setStopping(false)
                  }
                })()
              }}
              disabled={stopping}
            >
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
    // A SOFT lift: the color scheme-following shadowSoft (pale slate on light,
    // true dark on dark, alpha in the token) — pure black read dirty
    // at any opacity.
    boxShadow: `0 5px 16px ${color.shadowSoft}`,
  },
  composerRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  closedText: { paddingHorizontal: 8, paddingVertical: 8, color: color.inkMuted, fontSize: 14 },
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
