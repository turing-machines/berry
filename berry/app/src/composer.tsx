import { Ionicons } from "@expo/vector-icons"
import { useCallback, useState } from "react"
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

/**
 * THE COMPOSER: the draft and nothing else. The grow-to-cap input,
 * Enter-sends, and the one action button — Stop while the step runs and
 * the draft is empty, Send once there is a draft. Everything here is
 * glass state until the send; a failed send returns the whole draft.
 */
const INPUT_MIN_HEIGHT = 62
const INPUT_MAX_HEIGHT = 148

export const Composer = ({
  ready,
  closed,
  busy,
  stopping,
  onSend,
  onStop,
}: {
  ready: boolean
  closed: boolean
  busy: boolean
  stopping: boolean
  onSend: (text: string) => Promise<boolean>
  onStop: () => void
}) => {
  const [draft, setDraft] = useState("")
  const [inputHeight, setInputHeight] = useState(INPUT_MIN_HEIGHT)

  const submit = useCallback(async () => {
    const text = draft
    setDraft("")
    setInputHeight(INPUT_MIN_HEIGHT)
    if (!(await onSend(text))) {
      setDraft(text) // a failed send returns the whole draft
    }
  }, [draft, onSend])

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
      <View style={styles.composer}>
        <Text style={styles.closedText}>This head is closed.</Text>
      </View>
    )
  }

  const hasDraft = draft.trim() !== ""
  const stopMode = busy && !hasDraft
  const canSend = hasDraft && ready

  return (
    <View style={styles.composer}>
      <View style={styles.composerInner}>
        <TextInput
          style={[styles.input, { height: inputHeight }]}
          value={draft}
          onChangeText={(text) => {
            setDraft(text)
            if (text === "") setInputHeight(INPUT_MIN_HEIGHT)
          }}
          onKeyPress={onKeyPress}
          onContentSizeChange={(event) => {
            const content = event.nativeEvent.contentSize.height
            setInputHeight(Math.min(INPUT_MAX_HEIGHT, Math.max(INPUT_MIN_HEIGHT, content)))
          }}
          multiline
          placeholder={ready ? "Message berry" : "Waiting for the server…"}
          placeholderTextColor="#98a0ac"
          editable={ready}
        />
        {stopMode ? (
          <Pressable accessibilityLabel="Stop" style={[styles.actionButton, styles.stopAction]} onPress={onStop} disabled={stopping}>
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
