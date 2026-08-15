import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native"

import type { JsonValue } from "../../packages/protocol/api"
import type { CardFace, ChoiceSpec, FormSpec } from "./card-spec"
import { color } from "../../packages/ui/theme"

/**
 * THE CARD FACES (§12.1): how the glass draws its catalog — card-spec.ts
 * decides what a card IS, this module only renders. State stays the
 * record's: the fold's answers arrive as props and the chosen option or
 * landed values draw from them; the only local state is the ephemeral
 * input echo (a draft being typed, a just-sent flash) — the same class
 * as the composer's draft, never the card's truth.
 */

/** A just-sent act's local flash: controls rest until the record
 * answers or the window passes — a double tap teaches nothing. */
const SENT_WINDOW_MS = 2000

const useSentFlash = (settled: string): readonly [boolean, () => void] => {
  const [sent, setSent] = useState(false)
  useEffect(() => setSent(false), [settled])
  useEffect(() => {
    if (!sent) return
    const timer = setTimeout(() => setSent(false), SENT_WINDOW_MS)
    return () => clearTimeout(timer)
  }, [sent])
  return [sent, () => setSent(true)]
}

const ChoiceCard = ({ spec, face, onAct }: { spec: ChoiceSpec; face: CardFace; onAct: (event: JsonValue) => void }) => {
  const chosen = face.answers.choice
  const [sent, flash] = useSentFlash(JSON.stringify(chosen) ?? "")
  return (
    <View style={styles.card}>
      {spec.ask !== "" && <Text style={styles.ask}>{spec.ask}</Text>}
      <View style={styles.options}>
        {spec.options.map((option) => {
          const active = chosen === option.value
          return (
            <Pressable
              key={option.value}
              accessibilityLabel={`choose ${option.label}`}
              disabled={sent}
              style={[styles.option, active && styles.optionActive, sent && !active && styles.optionResting]}
              onPress={() => {
                flash()
                onAct({ choice: option.value })
              }}
            >
              {active && <Ionicons name="checkmark" size={13} color={color.onAccent} />}
              <Text style={[styles.optionText, active && styles.optionTextActive]}>{option.label}</Text>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}

const FormCard = ({ spec, face, onAct }: { spec: FormSpec; face: CardFace; onAct: (event: JsonValue) => void }) => {
  const landed = face.answers.form
  // The draft is the ephemeral input echo; the landed answer and the
  // spec's prefill seed it once — a fresh mount re-reads the record.
  const [draft, setDraft] = useState<Readonly<{ [name: string]: string }>>(() =>
    Object.fromEntries(
      spec.fields.map((field) => {
        const held = landed?.[field.name]
        return [field.name, typeof held === "string" ? held : typeof held === "number" ? String(held) : field.value]
      }),
    ),
  )
  const [sent, flash] = useSentFlash(JSON.stringify(landed) ?? "")
  const submit = (): void => {
    const values = Object.fromEntries(
      spec.fields.map((field) => {
        const text = draft[field.name] ?? ""
        const number = field.kind === "number" && text.trim() !== "" ? Number(text) : Number.NaN
        return [field.name, Number.isFinite(number) ? number : text]
      }),
    )
    flash()
    onAct({ form: values })
  }
  return (
    <View style={styles.card}>
      {spec.ask !== "" && <Text style={styles.ask}>{spec.ask}</Text>}
      {spec.fields.map((field) => (
        <View key={field.name} style={styles.field}>
          <Text style={styles.fieldLabel}>{field.label}</Text>
          <TextInput
            accessibilityLabel={field.label}
            style={[styles.input, field.lines > 1 && { minHeight: 20 * field.lines + 16 }]}
            value={draft[field.name] ?? ""}
            onChangeText={(text) => setDraft((prior) => ({ ...prior, [field.name]: text }))}
            secureTextEntry={field.kind === "secret"}
            keyboardType={field.kind === "number" ? "numeric" : "default"}
            multiline={field.lines > 1}
            placeholderTextColor={color.inkFaint}
          />
        </View>
      ))}
      <View style={styles.submitRow}>
        <Pressable accessibilityLabel={spec.submit} disabled={sent} style={[styles.submit, sent && styles.submitResting]} onPress={submit}>
          <Text style={styles.submitText}>{landed === undefined ? spec.submit : "Update"}</Text>
        </Pressable>
        {landed !== undefined && (
          <View style={styles.answered}>
            <Ionicons name="checkmark-circle" size={13} color={color.okDot} />
            <Text style={styles.answeredText}>answered</Text>
          </View>
        )}
      </View>
    </View>
  )
}

export const CardFaceView = ({ face, onAct }: { face: CardFace; onAct?: (block: string, event: JsonValue) => void }) => {
  const act = (event: JsonValue): void => onAct?.(face.block, event)
  if (face.spec.card === "choice") return <ChoiceCard spec={face.spec} face={face} onAct={act} />
  return <FormCard spec={face.spec} face={face} onAct={act} />
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    minWidth: 260,
    backgroundColor: color.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: color.border,
    padding: 12,
    gap: 8,
  },
  ask: { color: color.ink, fontSize: 14, fontWeight: "600" },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: color.accentEdge,
    backgroundColor: color.accentFill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  optionActive: { backgroundColor: color.accent, borderColor: color.accent },
  optionResting: { opacity: 0.5 },
  optionText: { color: color.accentDeep, fontSize: 13, fontWeight: "600" },
  optionTextActive: { color: color.onAccent },
  field: { gap: 4 },
  fieldLabel: { color: color.inkSecondary, fontSize: 12, fontWeight: "600" },
  input: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    backgroundColor: color.panel,
    color: color.ink,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
  },
  submitRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  submit: {
    alignSelf: "flex-start",
    backgroundColor: color.accent,
    borderRadius: 9,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  submitResting: { opacity: 0.5 },
  submitText: { color: color.onAccent, fontSize: 13, fontWeight: "600" },
  answered: { flexDirection: "row", alignItems: "center", gap: 4 },
  answeredText: { color: color.okDot, fontSize: 12 },
})
