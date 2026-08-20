import { useCallback, useEffect, useRef, useState } from "react"
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import type { BlobReceipt } from "../../../server/wire.ts"
import { ComposerStrip, type StagedAttachment } from "./attachments.tsx"
import type { Palette } from "./theme.ts"
import { COLUMN } from "./theme.ts"

/**
 * THE COMPOSER: the draft and nothing else — text plus staged
 * attachments, all glass state until the send. Files arrive by the
 * attach button, paste or drop (web); each uploads the moment it is
 * added through POST /blob, so a staged item is already durable bytes
 * and the send only references it. A failed upload shows its fault on
 * the tile and retries in place; removing a staged item abandons at
 * worst an unreferenced blob. A failed send returns the whole draft —
 * text and attachments alike. The typed words survive a reload: the
 * draft lives in glass-local memory until the send lands.
 */

const MIN_HEIGHT = 44
const MAX_HEIGHT = 148
const DRAFT_KEY = "berry/draft"

let stagedSeq = 0
const web = Platform.OS === "web"

const glassMemory = (globalThis as { localStorage?: { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void } }).localStorage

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
  palette,
  closed,
  busy,
  onSend,
  onStop,
  upload,
}: {
  palette: Palette
  closed: boolean
  /** the machine owes a cycle — the action button turns into the stop */
  busy: boolean
  onSend: (text: string, attachments: readonly Readonly<{ block: string; name?: string }>[]) => Promise<boolean>
  /** the console interrupt: cut the running turn */
  onStop: () => Promise<void>
  upload: (payload: Blob, mediaType: string) => Promise<BlobReceipt>
}) => {
  const [draft, setDraft] = useState(() => glassMemory?.getItem(DRAFT_KEY) ?? "")
  const holdDraft = useCallback((text: string) => {
    setDraft(text)
    glassMemory?.setItem(DRAFT_KEY, text)
  }, [])
  const [height, setHeight] = useState(MIN_HEIGHT)
  const [staged, setStaged] = useState<readonly StagedAttachment[]>([])
  const [stopping, setStopping] = useState(false)
  const stagedRef = useRef(staged)
  stagedRef.current = staged
  const [dropping, setDropping] = useState(false)

  const beginUpload = useCallback(
    (id: string, file: File) => {
      void (async () => {
        try {
          const receipt = await upload(file, file.type !== "" ? file.type : "application/octet-stream")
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
        const id = `staged-${(stagedSeq += 1)}`
        const mediaType = file.type !== "" ? file.type : "application/octet-stream"
        const face = mediaType.split("/")[0]
        const previewUrl = face === "image" || face === "video" ? objectUrlOf(file) : undefined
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

  // paste and drop land files into the draft anywhere on the page (web);
  // a drag over the page lights the drop hint
  useEffect(() => {
    if (!web || closed) return
    const doc = (globalThis as { document?: Document }).document
    if (doc === undefined) return
    const onPaste = (event: Event): void => {
      const files = (event as ClipboardEvent).clipboardData?.files
      if (files !== undefined && files.length > 0) addFiles(Array.from(files))
    }
    const onDrop = (event: Event): void => {
      const transfer = (event as DragEvent).dataTransfer
      event.preventDefault()
      setDropping(false)
      if (transfer !== null && transfer.files.length > 0) addFiles(Array.from(transfer.files))
    }
    const onDragOver = (event: Event): void => {
      event.preventDefault()
      setDropping(true)
    }
    const onDragLeave = (event: Event): void => {
      if ((event as DragEvent).relatedTarget === null) setDropping(false)
    }
    doc.addEventListener("paste", onPaste)
    doc.addEventListener("drop", onDrop)
    doc.addEventListener("dragover", onDragOver)
    doc.addEventListener("dragleave", onDragLeave)
    return () => {
      doc.removeEventListener("paste", onPaste)
      doc.removeEventListener("drop", onDrop)
      doc.removeEventListener("dragover", onDragOver)
      doc.removeEventListener("dragleave", onDragLeave)
    }
  }, [addFiles, closed])

  const submit = useCallback(async () => {
    const text = draft.trim()
    const attachments = stagedRef.current
    if (attachments.some((item) => item.status !== "ready")) return
    if (text === "" && attachments.length === 0) return
    holdDraft("")
    setHeight(MIN_HEIGHT)
    setStaged([])
    const refs = attachments
      .filter((item): item is StagedAttachment & { descriptor: string } => item.descriptor !== undefined)
      .map((item) => ({ block: item.descriptor, name: item.name }))
    if (!(await onSend(text, refs))) {
      // a failed send returns the whole draft — text and attachments
      // alike — without stomping what was typed or staged meanwhile
      setDraft((current) => {
        const kept = current === "" ? text : current
        glassMemory?.setItem(DRAFT_KEY, kept)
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
  }, [draft, holdDraft, onSend])

  if (closed) {
    return (
      <View style={[styles.bar, { borderColor: palette.border }]}>
        <Text style={{ color: palette.dim, padding: 12, fontSize: 13 }}>closed — the trace stays readable but takes no input</Text>
      </View>
    )
  }

  const hasContent = draft.trim() !== "" || staged.length > 0
  const uploading = staged.some((item) => item.status === "uploading")
  const failed = staged.some((item) => item.status === "failed")
  // the legacy law: while the machine works and nothing is drafted, the
  // action button IS the stop — typing flips it back to send
  const stopMode = busy && !hasContent
  const canSend = hasContent && !uploading && !failed

  return (
    <View style={[styles.bar, { borderColor: palette.border }, dropping && { backgroundColor: palette.panel }]}>
      <View style={styles.column}>
        {dropping && (
          <Text style={[styles.dropHint, { color: palette.accent }]}>drop files to attach</Text>
        )}
        <ComposerStrip staged={staged} palette={palette} onRemove={removeStaged} onRetry={retryStaged} onClear={clearStaged} />
        <View style={styles.row}>
          {web && (
            <Pressable accessibilityLabel="Attach files" style={[styles.attach, { backgroundColor: palette.panel, borderColor: palette.border }]} onPress={pick}>
              <Text style={{ color: palette.dim, fontSize: 20, lineHeight: 22 }}>＋</Text>
            </Pressable>
          )}
          <TextInput
            multiline
            value={draft}
            onChangeText={(text) => {
              holdDraft(text)
              if (text === "") setHeight(MIN_HEIGHT)
            }}
            placeholder="write to the machine"
            placeholderTextColor={palette.dim}
            onContentSizeChange={(event) => setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, event.nativeEvent.contentSize.height + 20)))}
            onKeyPress={(event) => {
              const key = event.nativeEvent as { key?: string; shiftKey?: boolean }
              if (web && key.key === "Enter" && key.shiftKey !== true) {
                event.preventDefault()
                void submit()
              }
            }}
            style={[styles.input, { color: palette.text, height, backgroundColor: palette.panel, borderColor: palette.border }]}
          />
          {stopMode ? (
            <Pressable
              accessibilityLabel="Stop"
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
              style={({ pressed }) => [styles.send, { backgroundColor: palette.bad, opacity: pressed || stopping ? 0.8 : 1 }]}
            >
              {stopping ? (
                <ActivityIndicator size="small" color={palette.accentText} />
              ) : (
                <Text style={{ color: palette.accentText, fontWeight: "600" }}>■ Stop</Text>
              )}
            </Pressable>
          ) : (
            <Pressable
              accessibilityLabel="Send"
              onPress={() => void submit()}
              disabled={!canSend}
              style={({ pressed }) => [styles.send, { backgroundColor: palette.accent, opacity: !canSend ? 0.4 : pressed ? 0.8 : 1 }]}
            >
              {uploading ? (
                <ActivityIndicator size="small" color={palette.accentText} />
              ) : (
                <Text style={{ color: palette.accentText, fontWeight: "600" }}>Send</Text>
              )}
            </Pressable>
          )}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { padding: 10, borderTopWidth: 1 },
  // the composer follows the feed's reading measure (COLUMN)
  column: { gap: 6, width: "100%", maxWidth: COLUMN, alignSelf: "center" },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  dropHint: { fontSize: 12, textAlign: "center", paddingBottom: 2 },
  attach: { width: 40, height: 44, borderRadius: 12, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  input: { flex: 1, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  send: { borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, minWidth: 64, alignItems: "center" },
})
