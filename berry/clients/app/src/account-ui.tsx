import type { ComponentProps, ReactNode } from "react"
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import { color, themedStyles } from "./theme"

export function Action({ label, onPress, disabled = false, primary = false, selected = false, id, icon }: { label: string; onPress(): void; disabled?: boolean; primary?: boolean; selected?: boolean; id?: string; icon?: ComponentProps<typeof Ionicons>["name"] }) {
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [accountStyles.button, primary && accountStyles.primary, selected && accountStyles.selected, (disabled || pressed) && { opacity: disabled ? 0.5 : 0.75 }]}>
    {icon && <Ionicons name={icon} size={20} color={primary ? color.accentGroundInk : selected ? color.accent : color.ink} accessible={false} />}
    <Text style={[accountStyles.buttonText, primary && { color: color.accentGroundInk }, selected && { color: color.accent }]}>{label}</Text>
  </Pressable>
}
export function Field({ label, value, onChange, password = false, email = false, disabled = false, readOnly = false, onSubmit, id, maxLength }: {
  label: string; value: string; onChange?(value: string): void; password?: boolean; email?: boolean; disabled?: boolean; readOnly?: boolean; onSubmit?(): void; id?: string; maxLength?: number
}) {
  return <View style={accountStyles.field}><Text style={accountStyles.label}>{label}</Text>
    <TextInput testID={id} accessibilityLabel={label} value={value} onChangeText={onChange} editable={!disabled && !readOnly} secureTextEntry={password}
      autoCapitalize={email || password ? "none" : "words"} autoCorrect={!email && !password} keyboardType={email ? "email-address" : "default"}
      autoComplete={password ? "current-password" : email ? "email" : "name"} maxLength={maxLength ?? (password ? 128 : email ? 254 : 100)}
      onSubmitEditing={onSubmit} style={[accountStyles.input, disabled && { opacity: 0.6 }]} />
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
  content: { flexGrow: 1, padding: 28, alignItems: "center" },
  frame: { width: "100%", maxWidth: 1060, gap: 28, paddingVertical: 20 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  heading: { color: color.ink, fontSize: 30, fontWeight: "700", letterSpacing: -0.7 },
  subheading: { color: color.ink, fontSize: 18, fontWeight: "600" },
  brand: { color: color.accent, fontSize: 24, fontWeight: "700" },
  note: { color: color.inkSecondary, fontSize: 14, lineHeight: 22 },
  label: { color: color.ink, fontSize: 14, fontWeight: "500" },
  field: { gap: 8 },
  input: { color: color.ink, backgroundColor: color.surface, borderColor: color.border, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, minHeight: 46 },
  button: { flexDirection: "row", gap: 10, borderColor: color.border, borderWidth: 1, borderRadius: 12, paddingHorizontal: 18, paddingVertical: 12, minHeight: 44, alignItems: "center", justifyContent: "center", backgroundColor: color.surface },
  buttonText: { color: color.ink, fontSize: 14, fontWeight: "600" },
  primary: { backgroundColor: color.accentGround, borderColor: color.accentGround },
  selected: { backgroundColor: color.accentSoft, borderColor: color.accentSoft },
  panel: { backgroundColor: color.surface, padding: 24, borderWidth: 1, borderColor: color.border, borderRadius: 16, gap: 18 },
  message: { color: color.ink, fontSize: 14, lineHeight: 22, paddingVertical: 12 },
}))
