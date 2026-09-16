import { Ionicons } from "@expo/vector-icons"
import type { ReactNode } from "react"
import { Pressable, Text, View } from "react-native"
import { color, themedStyles } from "./theme"

export const RAIL_WIDTH = 68

/** The places of the app a person moves between: what stands selected here is what the workspace shows. */
export type Place = "chat" | "settings" | "account"

const RailButton = ({ icon, label, active, onPress, children }: Readonly<{
  icon?: keyof typeof Ionicons.glyphMap; label: string; active: boolean; onPress(): void; children?: ReactNode
}>) => (
  <Pressable role="button" accessibilityLabel={label} accessibilityState={{ selected: active }} onPress={onPress} hitSlop={4}
    style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}>
    <View style={[styles.glyph, active && styles.glyphOn]}>
      {children ?? <Ionicons name={icon!} size={21} color={active ? color.accent : color.inkSecondary} />}
    </View>
    <Text numberOfLines={1} style={[styles.label, active && styles.labelOn]}>{label}</Text>
  </Pressable>
)

/** The sidebar a desktop app keeps at its left, always in view: the chat at the top, the settings and the
 * person's own account at the bottom. One place is selected, and the workspace beside the rail shows it. */
export const Rail = ({ place, onPlace, account }: Readonly<{
  place: Place
  onPlace(place: Place): void
  /** The person's name or address for the initial in the account circle; absent where there is no account. */
  account?: string | null
}>) => (
  <View id="berry-rail" style={styles.rail}>
    <View style={styles.group}>
      <RailButton icon="chatbubble-ellipses-outline" label="Chat" active={place === "chat"} onPress={() => onPlace("chat")} />
    </View>
    <View style={styles.group}>
      <RailButton icon="settings-outline" label="Settings" active={place === "settings"} onPress={() => onPlace("settings")} />
      {account !== undefined && (
        <RailButton label="Account" active={place === "account"} onPress={() => onPlace("account")}>
          <View style={[styles.circle, place === "account" && styles.circleOn]}>
            {account ? <Text style={styles.initial}>{account.slice(0, 1).toUpperCase()}</Text> : <Ionicons name="person" size={15} color={color.bubbleOutInk} />}
          </View>
        </RailButton>
      )}
    </View>
  </View>
)

const styles = themedStyles(() => ({
  rail: { width: RAIL_WIDTH, alignItems: "center", justifyContent: "space-between", paddingTop: 10, paddingBottom: 12, backgroundColor: color.panel, borderRightWidth: 1, borderRightColor: color.border },
  group: { alignItems: "center", gap: 10 },
  button: { width: RAIL_WIDTH - 8, alignItems: "center", gap: 3 },
  buttonPressed: { opacity: 0.7 },
  glyph: { width: 44, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  glyphOn: { backgroundColor: color.accentSoft },
  label: { color: color.inkMuted, fontSize: 10, fontWeight: "600" },
  labelOn: { color: color.accent },
  circle: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: color.bubbleOut },
  circleOn: { borderWidth: 2, borderColor: color.accent },
  initial: { color: color.bubbleOutInk, fontSize: 12, fontWeight: "700" },
}))
