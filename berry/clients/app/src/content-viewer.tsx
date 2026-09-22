import { Ionicons } from "@expo/vector-icons"
import { useCallback, useContext, type ReactNode } from "react"
import { Modal, Platform, Pressable, Text, View } from "react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"
import { useKeydown } from "./dom.ts"
import { color, themedStyles } from "./theme"

/** Files and locally rendered content share one full-screen surface and dismissal control. */
export const ContentViewer = ({ title, detail, actions, children, onClose }: Readonly<{ title: string; detail?: string; actions?: ReactNode; children: ReactNode; onClose(): void }>) => {
  const insets = useContext(SafeAreaInsetsContext)
  const ink = Platform.OS === "web" ? color.overlayInk : color.ink
  useKeydown(useCallback((event: KeyboardEvent) => { if (event.key === "Escape") onClose() }, [onClose]))
  return <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
    <View style={[styles.viewer, { paddingTop: insets?.top ?? 0, paddingBottom: insets?.bottom ?? 0 }]}>
      <View id="berry-viewer-head" style={styles.header}>
        <View style={styles.title}>
          <Text style={styles.name} numberOfLines={1}>{title}</Text>
          {detail && <Text style={styles.detail} numberOfLines={1}>{detail}</Text>}
        </View>
        {actions}
        <Pressable accessibilityLabel="Close viewer" onPress={onClose} hitSlop={8}><Ionicons name="close" size={20} color={ink} /></Pressable>
      </View>
      {children}
    </View>
  </Modal>
}

const styles = themedStyles(() => ({
  viewer: { flex: 1, backgroundColor: Platform.OS === "web" ? color.overlayBackdrop : color.surface },
  header: { flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 18, paddingVertical: 14 },
  title: { flex: 1, minWidth: 0, gap: 2 },
  name: { color: Platform.OS === "web" ? color.overlayInk : color.ink, fontSize: 14, fontWeight: "600" },
  detail: { color: Platform.OS === "web" ? color.overlayMuted : color.inkMuted, fontSize: 11 },
}))
