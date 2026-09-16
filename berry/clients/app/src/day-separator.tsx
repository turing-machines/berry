import { Text, View } from "react-native"
import { color, themedStyles } from "./theme"

/** The day a run of entries belongs to, the way a messenger names it: one look for the chat and for the activity. */
export const DaySeparator = ({ label }: Readonly<{ label: string }>) => (
  <View style={styles.day} accessibilityRole="header"><Text style={styles.dayLabel}>{label}</Text></View>
)

const styles = themedStyles(() => ({
  day: { alignItems: "center", paddingVertical: 8 },
  dayLabel: { color: color.inkMuted, fontSize: 12, fontWeight: "600", borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3, backgroundColor: color.fill, overflow: "hidden" },
}))
