import { Ionicons } from "@expo/vector-icons"
import { Pressable, Text, View } from "react-native"
import { color, themedStyles } from "./theme"

export const RAIL_WIDTH = 52

const RailButton = ({ icon, label, active = false, badge = false, onPress }: Readonly<{
  icon: keyof typeof Ionicons.glyphMap; label: string; active?: boolean; badge?: boolean; onPress(): void
}>) => (
  <Pressable role="button" accessibilityLabel={label} accessibilityState={{ selected: active }} onPress={onPress} hitSlop={4}
    style={({ pressed }) => [styles.button, active && styles.buttonOn, pressed && styles.buttonPressed]}>
    <Ionicons name={icon} size={21} color={active ? color.accent : color.inkSecondary} />
    {badge && <View style={styles.badge} />}
  </Pressable>
)

/** The thin rail a desktop messenger keeps at its left: the places of the app as icons, the person's own
 * account as the circle at the bottom. The chat itself needs no header; its controls float over the glass. */
export const Rail = ({ active, working, onChat, onActivity, onSettings, onAccount, account }: Readonly<{
  active: "chat" | "activity" | "other"
  /** The machine is working: a dot on the activity place says so without a word in the feed. */
  working: boolean
  onChat(): void
  onActivity(): void
  onSettings(): void
  onAccount?(): void
  /** The person's name or address, for the initial in the account circle. */
  account?: string
}>) => (
  <View id="berry-rail" style={styles.rail}>
    <View style={styles.group}>
      <RailButton icon="chatbubble-ellipses-outline" label="Chat" active={active === "chat"} onPress={onChat} />
      <RailButton icon="pulse-outline" label="Activity" active={active === "activity"} badge={working} onPress={onActivity} />
    </View>
    <View style={styles.group}>
      <RailButton icon="settings-outline" label="Settings" onPress={onSettings} />
      {onAccount && (
        <Pressable role="button" accessibilityLabel="Account" onPress={onAccount} hitSlop={4} style={({ pressed }) => [styles.account, pressed && styles.buttonPressed]}>
          {account ? <Text style={styles.initial}>{account.slice(0, 1).toUpperCase()}</Text> : <Ionicons name="person" size={17} color={color.bubbleOutInk} />}
        </Pressable>
      )}
    </View>
  </View>
)

const styles = themedStyles(() => ({
  rail: { width: RAIL_WIDTH, alignItems: "center", justifyContent: "space-between", paddingVertical: 10, backgroundColor: color.panel, borderRightWidth: 1, borderRightColor: color.border },
  group: { alignItems: "center", gap: 6 },
  button: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  buttonOn: { backgroundColor: color.accentSoft },
  buttonPressed: { opacity: 0.7 },
  badge: { position: "absolute", top: 8, right: 8, width: 8, height: 8, borderRadius: 4, backgroundColor: color.okDot, borderWidth: 1.5, borderColor: color.panel },
  account: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: color.bubbleOut, marginTop: 4 },
  initial: { color: color.bubbleOutInk, fontSize: 14, fontWeight: "700" },
}))
