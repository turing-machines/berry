import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import type { ChoiceSpec, FormSpec, UiAnswers, ViewKey } from "./ui-spec.ts"
import { color } from "./theme.ts"

/**
 * THE CONTROL FACES: how the glass draws its catalog — ui-spec.ts
 * decides what a control IS, this module only renders. State stays the
 * record's: the fold's answers arrive as props and the chosen option or
 * landed values draw from them; the only local state is the ephemeral
 * input echo (a draft being typed, a just-sent flash) — the same class
 * as the composer's draft, never the control's truth. A control without
 * a view is the transient's: inert by construction, the message has no
 * block yet, so no act can name it.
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

const ChoiceControl = ({ spec, answers, live, onAct }: { spec: ChoiceSpec; answers: UiAnswers; live: boolean; onAct: (event: unknown) => void }) => {
  const chosen = answers.choice
  const [sent, flash] = useSentFlash(JSON.stringify(chosen) ?? "")
  return (
    <View style={styles.control}>
      {spec.ask !== "" && <Text style={styles.ask}>{spec.ask}</Text>}
      <View style={styles.options}>
        {spec.options.map((option) => {
          const active = chosen === option.value
          return (
            <Pressable
              key={option.value}
              accessibilityLabel={`choose ${option.label}`}
              disabled={sent || !live}
              style={[styles.option, active && styles.optionActive, ((sent && !active) || !live) && styles.optionResting]}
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

const FormControl = ({ spec, answers, live, onAct }: { spec: FormSpec; answers: UiAnswers; live: boolean; onAct: (event: unknown) => void }) => {
  const landed = answers.form
  // The draft is the ephemeral input echo; the landed answer and the
  // declaration's prefill seed it once — a fresh mount re-reads the record.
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
        const number = field.type === "number" && text.trim() !== "" ? Number(text) : Number.NaN
        return [field.name, Number.isFinite(number) ? number : text]
      }),
    )
    flash()
    onAct({ form: values })
  }
  return (
    <View style={styles.control}>
      {spec.ask !== "" && <Text style={styles.ask}>{spec.ask}</Text>}
      {spec.fields.map((field) => (
        <View key={field.name} style={styles.field}>
          <Text style={styles.fieldLabel}>{field.label}</Text>
          <TextInput
            accessibilityLabel={field.label}
            style={[styles.input, field.lines > 1 && { minHeight: 20 * field.lines + 16 }]}
            value={draft[field.name] ?? ""}
            editable={live}
            onChangeText={(text) => setDraft((prior) => ({ ...prior, [field.name]: text }))}
            secureTextEntry={field.type === "secret"}
            keyboardType={field.type === "number" ? "numeric" : "default"}
            multiline={field.lines > 1}
            placeholderTextColor={color.inkFaint}
          />
        </View>
      ))}
      <View style={styles.submitRow}>
        <Pressable
          accessibilityLabel={spec.submit}
          disabled={sent || !live}
          style={[styles.submit, (sent || !live) && styles.submitResting]}
          onPress={submit}
        >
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

export const UiControl = ({
  spec,
  answers,
  view,
  onAct,
}: {
  spec: ChoiceSpec | FormSpec
  answers: UiAnswers
  /** absent for the transient's inert control — no block, no act road */
  view?: ViewKey
  onAct?: (view: ViewKey, event: unknown) => void
}) => {
  const live = view !== undefined && onAct !== undefined
  const act = (event: unknown): void => {
    if (view !== undefined) onAct?.(view, event)
  }
  if (spec.kind === "choice") return <ChoiceControl spec={spec} answers={answers} live={live} onAct={act} />
  return <FormControl spec={spec} answers={answers} live={live} onAct={act} />
}

const styles = StyleSheet.create({
  control: {
    alignSelf: "stretch",
    minWidth: 260,
    maxWidth: 640,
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
