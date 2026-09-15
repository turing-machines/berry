import type { ComponentProps, ReactNode } from "react"
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import { color, themedStyles } from "./theme"

/** The account screens speak the same language as the chat: pill actions, grouped cards, one palette. */
export function Action({ label, onPress, disabled = false, primary = false, selected = false, id, icon }: { label: string; onPress(): void; disabled?: boolean; primary?: boolean; selected?: boolean; id?: string; icon?: ComponentProps<typeof Ionicons>["name"] }) {
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [accountStyles.button, primary && accountStyles.primary, selected && accountStyles.selected, (disabled || pressed) && { opacity: disabled ? 0.5 : 0.75 }]}>
    {icon && <Ionicons name={icon} size={18} color={primary ? color.bubbleOutInk : selected ? color.accent : color.ink} accessible={false} />}
    <Text style={[accountStyles.buttonText, primary && { color: color.bubbleOutInk }, selected && { color: color.accent }]}>{label}</Text>
  </Pressable>
}
export function Field({ label, value, onChange, password = false, email = false, url = false, disabled = false, readOnly = false, onSubmit, id, maxLength }: {
  label: string; value: string; onChange?(value: string): void; password?: boolean; email?: boolean; url?: boolean; disabled?: boolean; readOnly?: boolean; onSubmit?(): void; id?: string; maxLength?: number
}) {
  return <View style={accountStyles.field}><Text style={accountStyles.label}>{label}</Text>
    <TextInput testID={id} accessibilityLabel={label} value={value} onChangeText={onChange} editable={!disabled && !readOnly} secureTextEntry={password}
      autoCapitalize={email || password || url ? "none" : "words"} autoCorrect={!email && !password && !url} keyboardType={url ? "url" : email ? "email-address" : "default"}
      autoComplete={password ? "current-password" : email ? "email" : url ? "off" : "name"} maxLength={maxLength ?? (password ? 128 : email ? 254 : url ? 256 : 100)}
      placeholderTextColor={color.inkFaint} onSubmitEditing={onSubmit} style={[accountStyles.input, (disabled || readOnly) && { opacity: 0.7 }]} />
  </View>
}
export const Panel = ({ children }: { children: ReactNode }) => <View style={accountStyles.panel}>{children}</View>
export const Note = ({ children }: { children: ReactNode }) => <Text style={accountStyles.note}>{children}</Text>
export const Message = ({ text }: { text: string }) => text ? <Text testID="account-message" accessibilityRole="alert" accessibilityLiveRegion="polite" style={accountStyles.message}>{text}</Text> : null

export const WorkspaceLoading = () => <View testID="workspace-loading" accessibilityLabel="Opening workspace" accessibilityRole="progressbar"
  style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: color.ground }}>
  <ActivityIndicator size="large" color={color.accent} />
</View>

export const accountStyles = themedStyles(() => ({
  screen: { flex: 1, backgroundColor: color.ground },
  content: { flexGrow: 1, paddingHorizontal: 16, paddingVertical: 16, alignItems: "center" },
  frame: { width: "100%", maxWidth: 640, gap: 14 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  heading: { color: color.ink, fontSize: 20, fontWeight: "700", letterSpacing: -0.3 },
  subheading: { color: color.ink, fontSize: 14, fontWeight: "600" },
  brand: { color: color.accent, fontSize: 18, fontWeight: "700" },
  note: { color: color.inkSecondary, fontSize: 13, lineHeight: 19 },
  label: { color: color.inkMuted, fontSize: 12, fontWeight: "600" },
  field: { gap: 6 },
  input: { color: color.ink, backgroundColor: color.fill, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, minHeight: 42 },
  button: { flexDirection: "row", gap: 8, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 9, minHeight: 38, alignItems: "center", justifyContent: "center", backgroundColor: color.fill },
  buttonText: { color: color.ink, fontSize: 13, fontWeight: "600" },
  primary: { backgroundColor: color.bubbleOut },
  selected: { backgroundColor: color.accentSoft },
  panel: { backgroundColor: color.surface, padding: 14, borderWidth: 1, borderColor: color.border, borderRadius: 12, gap: 12 },
  message: { color: color.ink, fontSize: 13, lineHeight: 19, paddingVertical: 6 },
}))
