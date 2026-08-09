import { Ionicons } from "@expo/vector-icons"
import { Linking, Pressable, StyleSheet, Text, View } from "react-native"

import type { AttachmentRef } from "./feed"
import type { ScreenEventHandler } from "./attachments"
import { screenUrl } from "./attachments"
import { DomScreen, isWeb } from "./dom"

/**
 * The global screen pane: one live screen at full height beside the chat.
 * The feed shows screens as compact chips; this pane is where they live.
 * Holds no state the tape cannot re-derive — the shown screen is an
 * addressed blob, nothing more.
 */
export const ScreenPane = ({
  item,
  serverUrl,
  onClose,
  onScreenEvent,
  onScreenFault,
}: {
  item: AttachmentRef
  serverUrl: string
  onClose: () => void
  onScreenEvent?: ScreenEventHandler
  onScreenFault?: ScreenEventHandler
}) => {
  const url = screenUrl(serverUrl, item)
  return (
    <View style={styles.pane}>
      <View style={styles.header}>
        <Ionicons name="globe-outline" size={15} color="#5b6270" />
        <Text style={styles.title} numberOfLines={1}>
          {item.label}
        </Text>
        <Pressable accessibilityLabel="Open in a new tab" style={styles.button} onPress={() => void Linking.openURL(url)}>
          <Ionicons name="open-outline" size={17} color="#5b6270" />
        </Pressable>
        <Pressable accessibilityLabel="Close the screen" style={styles.button} onPress={onClose}>
          <Ionicons name="close" size={19} color="#5b6270" />
        </Pressable>
      </View>
      <View style={styles.body}>
        {/* One screen, two hosts: a sandboxed frame on web, a WebView off
            it. What the screen may reach and how it speaks back is decided
            in screen-frame.ts for both — this is only where it hangs. */}
        <DomScreen
          src={url}
          title={item.label}
          {...(onScreenEvent !== undefined ? { onEvent: (event: unknown) => onScreenEvent(item.block, event) } : {})}
          {...(onScreenFault !== undefined ? { onFault: (fault: unknown) => onScreenFault(item.block, fault) } : {})}
          style={
            isWeb
              ? { width: "100%", height: "100%", border: "none", display: "block", backgroundColor: "#ffffff" }
              : { flex: 1, backgroundColor: "#ffffff" }
          }
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  pane: {
    flex: 1,
    backgroundColor: "#ffffff",
    borderLeftWidth: 1,
    borderLeftColor: "#e3e7ee",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#e3e7ee",
  },
  title: { flex: 1, fontSize: 13, fontWeight: "600", color: "#30343c" },
  button: { padding: 4 },
  body: { flex: 1, backgroundColor: "#ffffff" },
})
