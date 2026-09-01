import { Platform, StyleSheet, Text, View } from "react-native"
import { Ionicons } from "@expo/vector-icons"

import type { MachineHandle } from "./use-machine.ts"
import { color, font } from "./theme.ts"

/**
 * THE MODEL BAR, the legacy's floor: one thin strip along the shell's
 * bottom stating the RESOLVED model — the machine's own fact from the
 * trace, never a client-local mirror.
 */
export const ModelBar = ({ machine }: { machine: MachineHandle }) => (
  <View style={styles.bar}>
    <Ionicons name="sparkles-outline" size={12} color={color.inkMuted} />
    <Text style={styles.current} numberOfLines={1}>
      {machine.currentModel}
    </Text>
  </View>
)

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 3,
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderTopColor: color.border,
    minHeight: 24,
  },
  current: { fontSize: 11, color: color.inkSecondary, flexShrink: 1, ...(Platform.OS === "web" ? { fontFamily: font.mono } : {}) },
})
