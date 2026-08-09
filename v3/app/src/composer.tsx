import { Ionicons } from "@expo/vector-icons"
import { useCallback, useRef, useState } from "react"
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

import type { PickedFile } from "./use-berry"

/**
 * THE COMPOSER: the draft and nothing else. Text, attached files, the
 * grow-to-cap input, Enter-sends, and the one action button — Stop while
 * the step runs and the draft is empty, Send once there is a draft.
 * Everything here is glass state until the send; a failed send returns
 * the whole draft.
 */
const INPUT_MIN_HEIGHT = 62
const INPUT_MAX_HEIGHT = 148

/** A draft attachment: picked, shown as a removable chip, sent with the
 * message — nothing leaves the composer until the user sends. */
type DraftFile = Readonly<{ id: number; file: PickedFile }>

export const Composer = ({
  ready,
  closed,
  busy,
  stopping,
  onSend,
  onStop,
}: {
  /** The server is known: sending is possible. */
  ready: boolean
  closed: boolean
  busy: boolean
  stopping: boolean
  onSend: (text: string, files: readonly PickedFile[]) => Promise<boolean>
  onStop: () => void
}) => {
  const [draft, setDraft] = useState("")
  const [drafted, setDrafted] = useState<readonly DraftFile[]>([])
  const [inputHeight, setInputHeight] = useState(INPUT_MIN_HEIGHT)
  const draftSequence = useRef(0)

  const submit = useCallback(async () => {
    const text = draft
    const files = drafted
    setDraft("")
    setDrafted([])
    setInputHeight(INPUT_MIN_HEIGHT)
    if (!(await onSend(text, files.map((entry) => entry.file)))) {
      // A failed send returns the whole draft to the composer.
      setDraft(text)
      setDrafted(files)
    }
  }, [draft, drafted, onSend])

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

  const pickFiles = useCallback(() => {
    if (Platform.OS !== "web") return
    const input = document.createElement("input")
    input.type = "file"
    input.multiple = true
    input.onchange = () => {
      const picked = Array.from(input.files ?? []).map((file): DraftFile => ({ id: (draftSequence.current += 1), file }))
      if (picked.length > 0) setDrafted((prior) => [...prior, ...picked])
    }
    input.click()
  }, [])

  if (closed) {
    return (
      <View style={styles.composer}>
        <Text style={styles.closedText}>This head is closed.</Text>
      </View>
    )
  }

  const hasDraft = draft.trim() !== "" || drafted.length > 0
  const stopMode = busy && !hasDraft
  const canSend = hasDraft && ready

  return (
    <View style={styles.composer}>
      {drafted.length > 0 && (
        <View style={styles.draftRow}>
          {drafted.map((entry) => (
            <View key={entry.id} style={styles.draftChip}>
              <Ionicons name="document-outline" size={14} color="#5b6270" />
              <Text style={styles.draftChipText} numberOfLines={1}>
                {entry.file.name}
              </Text>
              <Pressable
                accessibilityLabel={`Remove ${entry.file.name}`}
                style={styles.draftChipRemove}
                onPress={() => setDrafted((prior) => prior.filter((one) => one.id !== entry.id))}
              >
                <Ionicons name="close" size={14} color="#5b6270" />
              </Pressable>
            </View>
          ))}
        </View>
      )}
      <View style={styles.composerInner}>
        <Pressable
          accessibilityLabel="Attach files"
          style={[styles.attachButton, !ready && styles.actionDisabled]}
          onPress={pickFiles}
          disabled={!ready}
        >
          <Ionicons name="add" size={22} color="#5b6270" />
        </Pressable>
        <TextInput
          style={[styles.input, { height: inputHeight }]}
          value={draft}
          onChangeText={(text) => {
            setDraft(text)
            if (text === "") setInputHeight(INPUT_MIN_HEIGHT)
          }}
          onKeyPress={onKeyPress}
          onContentSizeChange={(event) => {
            // contentSize already includes padding; adding to it loops
            // the field up to the cap.
            const content = event.nativeEvent.contentSize.height
            setInputHeight(Math.min(INPUT_MAX_HEIGHT, Math.max(INPUT_MIN_HEIGHT, content)))
          }}
          multiline
          placeholder={ready ? "Message berry" : "Waiting for the server…"}
          placeholderTextColor="#98a0ac"
          editable={ready}
        />
        {stopMode ? (
          <Pressable
            accessibilityLabel="Stop"
            style={[styles.actionButton, styles.stopAction]}
            onPress={onStop}
            disabled={stopping}
          >
            {stopping ? <ActivityIndicator size="small" color="#ffffff" /> : <Ionicons name="stop" size={18} color="#ffffff" />}
          </Pressable>
        ) : (
          <Pressable
            accessibilityLabel="Send"
            style={[styles.actionButton, !canSend && styles.actionDisabled]}
            onPress={() => void submit()}
            disabled={!canSend}
          >
            <Ionicons name="arrow-up" size={20} color="#ffffff" />
          </Pressable>
        )}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  composer: {
    borderTopWidth: 1,
    borderTopColor: "#e3e7ee",
    backgroundColor: "#ffffff",
  },
  composerInner: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  draftRow: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  draftChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#eef1f5",
    borderRadius: 999,
    paddingLeft: 10,
    paddingRight: 4,
    paddingVertical: 4,
    maxWidth: 240,
  },
  draftChipText: { fontSize: 13, color: "#1c1f26", flexShrink: 1 },
  draftChipRemove: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  closedText: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
    color: "#8a8f99",
    fontSize: 14,
  },
  input: {
    flex: 1,
    fontSize: 15,
    lineHeight: 21,
    color: "#1c1f26",
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: "#f2f4f7",
    borderRadius: 14,
  },
  attachButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#eef1f5",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 11,
  },
  actionButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#1d6ef2",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 11,
  },
  stopAction: { backgroundColor: "#c94f3f" },
  actionDisabled: { opacity: 0.4 },
})
