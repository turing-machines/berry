import { Ionicons } from "@expo/vector-icons"
import { createElement, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react"
import { Image, Linking, Platform, Pressable, ScrollView, Switch, Text, TextInput, View, useWindowDimensions } from "react-native"

import type { WireJson as JsonValue } from "../../../server/wire.ts"
import { ICONS } from "../../../utils/cards.ts"
import { record } from "../../../utils/objects.ts"
import { CHART_HEIGHT, chartSvg, type ChartBlock } from "../../../utils/chart-svg.ts"
import { chartDocument } from "./chart-document.ts"
import { DocumentFrame } from "./document-frame"
import { tokensOf } from "./palette.ts"
import { referenceLink, type ReferenceLink } from "./screen-link.ts"
import { useScheme } from "./scheme"
import { color, themedStyles } from "./theme"

/** The components a card is drawn with, one per catalogue type (utils/cards.ts), on the platform's own primitives
 * and the Glass theme, the same on Desktop, Web and the phone. A component is a function of its resolved props,
 * the paths its bound props write back to, an `emit` for its events and its drawn children: it holds no state of
 * the card's, only what a draft needs between two keystrokes. */
type Fields = Readonly<{ [key: string]: JsonValue }>
export type Kit = Readonly<{
  props: Fields
  /** Prop name to the state path it writes back to, for `$bindState` and `$bindItem`. */
  bindings: Readonly<Record<string, string>>
  write(prop: string, value: JsonValue): void
  emit(event: string): void
  /** An event fired from within a row or a mark: the item and its index stand as `$item` and `$index` for the bindings. */
  emitFor(event: string, item: JsonValue, index: number): void
  children: ReactNode
  /** The check a bound input failed, by the path it writes, after a report tried to leave. */
  problems: Readonly<Record<string, string>>
  /** An input registers what would keep a report from leaving, by the path it writes; the report runs every check. */
  register(path: string, check: () => string | undefined): () => void
  /** A secret field registers how its key is stored: the report stores every key first, and leaves only when all are
   * stored, so the card never holds a value and the report carries `{secret: NAME}` alone. The answer is what kept it. */
  seal(key: string, store: () => Promise<string | undefined>): () => void
  /** The machine's key store door, when this surface has one: `PUT /secrets/:name` {value, uses}. */
  storeSecret: ((name: string, value: string, uses: readonly string[]) => Promise<void>) | undefined
  source(address: string): string
  onOpen(link: ReferenceLink): void
  /** The card is sending a report: controls rest until it lands or the moment passes. */
  resting: boolean
}>
export type Component = (kit: Kit) => ReactNode

const str = (value: JsonValue | undefined, fallback = ""): string => typeof value === "string" ? value : typeof value === "number" ? String(value) : fallback
const num = (value: JsonValue | undefined): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined
const list = (value: JsonValue | undefined): readonly JsonValue[] => Array.isArray(value) ? value : []
const rec = (value: JsonValue | undefined): Fields => (record(value) as Fields | undefined) ?? {}

const GAP = { none: 0, sm: 4, md: 8, lg: 16 } as const
const TONE = { info: ["information-circle", color.accent], success: ["checkmark-circle", color.okDot], warning: ["warning", color.warn], danger: ["alert-circle", color.danger], muted: ["ellipse", color.inkMuted] } as const
const STEP = { done: ["checkmark-circle", color.okDot], active: ["radio-button-on", color.accent], todo: ["ellipse-outline", color.inkFaint], failed: ["close-circle", color.danger] } as const
const toneOf = (value: JsonValue | undefined): keyof typeof TONE => typeof value === "string" && value in TONE ? value as keyof typeof TONE : "info"
const trendInk = (trend: JsonValue | undefined): string => trend === "up" ? color.okDot : trend === "down" ? color.danger : color.inkMuted
const iconName = (value: JsonValue | undefined): (typeof ICONS)[number] | undefined => ICONS.find(known => known === value)

const imageUri = (image: JsonValue | undefined, source: Kit["source"]): string | undefined =>
  typeof image !== "string" ? undefined : /^sha256:[0-9a-f]{64}$/.test(image) ? source(image.slice(7)) : /^https?:\/\//.test(image) ? image : undefined

/** A prop the component draws and may write: the bound path's value when bound, else its own draft. */
const useDraft = <T extends JsonValue>(kit: Kit, prop: string, held: T): readonly [T, (value: T) => void] => {
  const [local, setLocal] = useState<T>(held)
  const bound = prop in kit.bindings
  return [bound ? held : local, value => { if (bound) kit.write(prop, value); else setLocal(value) }]
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/, PHONE = /^\+?[\d\s().-]{5,}$/, DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/
/** What keeps a draft from leaving: the input's kind, then its checks, in the words the input shows under itself. */
const problemOf = (kind: string, checks: readonly JsonValue[], value: JsonValue): string | undefined => {
  const text = typeof value === "string" ? value.trim() : Array.isArray(value) ? "" : value === null || value === undefined ? "" : String(value)
  const empty = text === "" && !(Array.isArray(value) && value.length > 0)
  for (const check of checks) {
    const held = rec(check), type = str(held["type"]), message = typeof held["message"] === "string" ? held["message"] : undefined, arg = num(rec(held["args"])["value"])
    if (type === "required" && empty) return message ?? "Required"
    if (empty) continue
    if (type === "email" && !EMAIL.test(text)) return message ?? "Enter a valid email address"
    if (type === "url") try { new URL(text) } catch { return message ?? "Enter a web address with its https://" }
    if (type === "minLength" && arg !== undefined && text.length < arg) return message ?? `At least ${arg} characters`
    if (type === "maxLength" && arg !== undefined && text.length > arg) return message ?? `At most ${arg} characters`
    if (type === "min" && arg !== undefined && Number(text) < arg) return message ?? `At least ${arg}`
    if (type === "max" && arg !== undefined && Number(text) > arg) return message ?? `At most ${arg}`
    if (type === "pattern" && typeof rec(held["args"])["value"] === "string" && !new RegExp(rec(held["args"])["value"] as string, "u").test(text)) return message ?? "Does not match the expected format"
  }
  if (empty) return undefined
  switch (kind) {
    case "number": return Number.isFinite(Number(text)) ? undefined : "Enter a number"
    case "email": return EMAIL.test(text) ? undefined : "Enter a valid email address"
    case "phone": return PHONE.test(text) ? undefined : "Enter a valid phone number"
    case "url": try { new URL(text); return undefined } catch { return "Enter a web address with its https://" }
    case "date": return DATE.test(text) && !Number.isNaN(Date.parse(text)) ? undefined : "Enter a date as YYYY-MM-DD"
    case "time": return TIME.test(text) ? undefined : "Enter a time as HH:MM"
    default: return undefined
  }
}

/** An input registers its check under the path it writes while it is drawn. */
const useCheck = (kit: Kit, prop: string, kind: string, value: JsonValue): string | undefined => {
  const path = kit.bindings[prop], checks = list(kit.props["checks"])
  useEffect(() => path === undefined ? undefined : kit.register(path, () => problemOf(kind, checks, value)), [kit, path, kind, value, checks])
  return path === undefined ? undefined : kit.problems[path]
}

const Label = ({ text }: Readonly<{ text: string }>) => text === "" ? null : <Text style={styles.fieldLabel}>{text}</Text>
const Problem = ({ text, hint }: Readonly<{ text: string | undefined; hint: string }>) => text !== undefined ? <Text style={styles.problem} accessibilityLiveRegion="polite">{text}</Text> : hint !== "" ? <Text style={styles.hint}>{hint}</Text> : null

const KEYBOARD = { number: "numeric", email: "email-address", phone: "phone-pad", url: "url", date: "numbers-and-punctuation", time: "numbers-and-punctuation" } as const
const webInput = (type: string, label: string, value: string | number, extra: Record<string, unknown>, onChange: (value: string) => void) =>
  createElement("input", { type, value, "aria-label": label, ...extra, onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
    style: { font: "inherit", fontSize: 13, color: color.ink, background: color.panel, border: `1px solid ${color.border}`, borderRadius: 8, padding: "7px 10px", accentColor: color.accent, ...(type === "range" ? { width: "100%", padding: 0, border: 0, background: "transparent" } : {}) } })

const Chips = ({ options, chosen, resting, prefix, onPick }: Readonly<{ options: readonly JsonValue[]; chosen: ReadonlySet<string>; resting: boolean; prefix: string; onPick(value: string): void }>) => {
  const tall = options.some(option => rec(option)["detail"] !== undefined)
  return <View style={[styles.options, tall && styles.optionsColumn]}>{options.map((option, at) => {
    const held = rec(option), value = str(held["value"]), label = str(held["label"], value), detail = str(held["detail"]), active = chosen.has(value)
    return <Pressable key={`${at}:${value}`} accessibilityRole="button" accessibilityState={{ selected: active }} accessibilityLabel={`${prefix} ${label}`} disabled={resting}
      style={[styles.option, tall && styles.optionTall, active && styles.optionActive, resting && !active && styles.resting]} onPress={() => onPick(value)}>
      <View style={styles.optionRow}>{active && <Ionicons name="checkmark" size={13} color={color.onAccent} />}<Text style={[styles.optionText, active && styles.onAccent]}>{label}</Text></View>
      {detail !== "" && <Text style={[styles.optionDetail, active && styles.onAccent]}>{detail}</Text>}
    </Pressable>
  })}</View>
}

const ChartView = ({ kit }: Readonly<{ kit: Kit }>) => {
  const [width, setWidth] = useState(0)
  const labels = list(kit.props["labels"]).map(label => str(label))
  const series = kit.props["series"] !== undefined ? list(kit.props["series"]).map(member => ({ name: str(rec(member)["name"]), values: list(rec(member)["values"]).map(value => num(value) ?? 0) })) : [{ name: str(kit.props["title"]), values: list(kit.props["values"]).map(value => num(value) ?? 0) }]
  const block: ChartBlock = { kind: kit.props["kind"] === "line" || kit.props["kind"] === "pie" ? kit.props["kind"] : "bar", labels, series, ...(typeof kit.props["title"] === "string" ? { title: kit.props["title"] } : {}), ...(typeof kit.props["unit"] === "string" ? { unit: kit.props["unit"] } : {}) }
  const tokens = tokensOf(useScheme())
  const svg = chartSvg(block, { ink: tokens.ink, muted: tokens.inkMuted, grid: tokens.border }, width || 520)
  const html = chartDocument(svg, { background: tokens.surface, ink: tokens.ink, panel: tokens.panel, border: tokens.border })
  const onMessage = (data: unknown): void => {
    const press = rec(rec(data as JsonValue)["press"]), index = num(press["index"])
    if (index !== undefined) kit.emitFor("press", { index, label: labels[index] ?? "", value: series[0]?.values[index] ?? null }, index)
  }
  return <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ width: "100%", height: CHART_HEIGHT }}>
    <DocumentFrame html={html} title={str(kit.props["title"], `${block.kind} chart`)} onMessage={onMessage} />
  </View>
}

const FLOOR = 56
/** Column widths that share a room: proportional to their natural widths, none below the floor, or nothing when
 * even the floors do not fit. */
const fit = (natural: readonly number[], room: number): readonly number[] | undefined => {
  const widths = [...natural], free = natural.map(() => true)
  for (let pass = 0; pass <= natural.length; pass++) {
    const fixed = widths.reduce((sum, held, at) => sum + (free[at] ? 0 : held), 0), flexible = natural.reduce((sum, held, at) => sum + (free[at] ? held : 0), 0)
    if (flexible === 0) break
    const scale = (room - fixed) / flexible
    let changed = false
    natural.forEach((held, at) => { if (!free[at]) return; const scaled = Math.floor(held * scale); if (scaled < FLOOR) { widths[at] = FLOOR; free[at] = false; changed = true } else widths[at] = scaled })
    if (!changed) break
  }
  return widths.reduce((sum, held) => sum + held, 0) <= room ? widths : undefined
}

const numeric = (cell: string): number | undefined => { const held = Number(cell.replace(/[^\d.-]/g, "")); return /\d/.test(cell) && Number.isFinite(held) ? held : undefined }
const compare = (a: string, b: string): number => { const x = numeric(a), y = numeric(b); return x !== undefined && y !== undefined ? x - y : a.localeCompare(b) }

/** A table fills the width it is given when its columns fit, and scrolls sideways when they do not. The scroll view
 * never grows on its own: React Native's scroll views grow by default, and a horizontal one inside a card filled the
 * card to the bottom of the phone's screen with nothing in it (Pixel 9, 2026-09-22). */
const TableView = ({ kit }: Readonly<{ kit: Kit }>) => {
  const [sort, setSort] = useState<Readonly<{ column: number; descending: boolean }>>()
  const [width, setWidth] = useState(0)
  const { fontScale } = useWindowDimensions()
  const columns = list(kit.props["columns"]).map(member => rec(member)), rows = list(kit.props["rows"]).map((row, index) => ({ row: rec(row), index })), action = str(kit.props["action"])
  const cell = (row: Fields, column: Fields): string => str(row[str(column["key"])])
  const ordered = sort === undefined ? rows : [...rows].sort((a, b) => compare(cell(a.row, columns[sort.column] ?? {}), cell(b.row, columns[sort.column] ?? {})) * (sort.descending ? -1 : 1))
  // Columns take their whole texts where the room allows, else their longest words so a squeeze wraps lines at
  // spaces, else the table scrolls; widths are in the person's font size.
  const glyph = 7.5 * fontScale
  const longest = (text: string): number => Math.max(...text.split(/\s+/).map(word => word.length), 0)
  const measure = (by: (text: string) => number): readonly number[] => columns.map(column => Math.min(240, Math.max(FLOOR, Math.max(by(str(column["label"])), ...rows.map(({ row }) => by(cell(row, column)))) * glyph + 20)))
  const whole = measure(text => text.length), natural = measure(longest)
  // A row with an action is tapped whole: a chevron stands where a button would not fit a phone.
  const actionWidth = action === "" ? 0 : 28
  // Columns share the width they have, stretched or squeezed, down to a floor a word still fits in: a column at the
  // floor stays there and the others share what is left. Past the floor the table scrolls sideways, and its action
  // column stays a column of its own.
  const widths = width > 0 ? fit(whole, width - actionWidth) ?? fit(natural, width - actionWidth) ?? natural : whole
  return <View style={styles.table} onLayout={event => setWidth(event.nativeEvent.layout.width)}><ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.table} contentContainerStyle={styles.tableContent}><View>
    <View style={styles.tableHead}>{columns.map((column, at) => <Pressable key={at} accessibilityRole="button" accessibilityLabel={`Sort by ${str(column["label"])}`} style={[styles.cell, { width: widths[at] }]}
      onPress={() => setSort(prior => prior?.column !== at ? { column: at, descending: false } : prior.descending ? undefined : { column: at, descending: true })}>
      <Text style={[styles.headText, column["align"] === "end" && styles.right]}>{str(column["label"])}{sort?.column === at ? (sort.descending ? " ↓" : " ↑") : ""}</Text></Pressable>)}{action !== "" && <View style={[styles.cell, { width: actionWidth }]} />}</View>
    {ordered.map(({ row, index }) => {
      const cells = <>
        {columns.map((column, at) => <Text key={at} numberOfLines={2} style={[styles.cell, styles.cellText, { width: widths[at] }, column["align"] === "end" && styles.right]}>{cell(row, column)}</Text>)}
        {action !== "" && <View style={[styles.cell, { width: actionWidth, alignItems: "center" }]}><Ionicons name="chevron-forward" size={16} color={color.accent} /></View>}
      </>
      return action === "" ? <View key={index} style={styles.tableRow}>{cells}</View>
        : <Pressable key={index} accessibilityRole="button" accessibilityLabel={`${action} ${cell(row, columns[0] ?? {})}`} disabled={kit.resting} style={[styles.tableRow, kit.resting && styles.resting]} onPress={() => kit.emitFor("select", row, index)}>{cells}</Pressable>
    })}
  </View></ScrollView></View>
}

/** A secret field: what the person types stands in this field alone, never in the card's state, a report or the record.
 * When the card reports, the key goes to the machine's key store under its name, the field empties, and a bound value
 * reads `{secret: NAME}`, the one thing the card may tell of it (Stan staging trace 2026-09-23: a secret field reported
 * what the person typed). */
const SecretInputView = ({ kit }: Readonly<{ kit: Kit }>) => {
  const label = str(kit.props["label"]), name = str(kit.props["name"]), uses = list(kit.props["uses"]).map(use => str(use)).filter(use => use !== "")
  const [value, setValue] = useState("")
  const current = useRef(value)
  current.current = value
  const key = `secret:${name}`, checks = list(kit.props["checks"])
  const [stored, setStored] = useState<string | undefined>(undefined)
  useEffect(() => kit.register(key, () => problemOf("secret", checks, current.current)), [kit, key, checks])
  useEffect(() => kit.seal(key, async () => {
    const typed = current.current.trim()
    if (typed === "") return undefined
    if (kit.storeSecret === undefined) return "Keys are set in the Berry app"
    try { await kit.storeSecret(name, typed, uses) } catch { return "The key was not stored; try again" }
    setValue("")
    current.current = ""
    setStored(name)
    if ("value" in kit.bindings) kit.write("value", { secret: name })
    return undefined
  }), [kit, key, name, uses])
  const problem = kit.problems[key]
  return <View style={styles.field}><Label text={label} />
    <TextInput accessibilityLabel={label || name} style={styles.input} value={value} onChangeText={next => { setValue(next); setStored(undefined); kit.emit("change") }} onSubmitEditing={() => kit.emit("submit")}
      secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="password" placeholder={str(kit.props["placeholder"], stored === undefined ? "" : "Stored")} placeholderTextColor={color.inkFaint} />
    <Problem text={problem} hint={stored === undefined ? str(kit.props["hint"]) : `Stored as ${stored}`} /></View>
}

/** A text entry by its kind; a secret field is a component of its own, since it never drafts into the card's state. */
const InputView = ({ kit }: Readonly<{ kit: Kit }>) => str(kit.props["kind"]) === "secret" ? <SecretInputView kit={kit} /> : <TextFieldView kit={kit} />

const TextFieldView = ({ kit }: Readonly<{ kit: Kit }>) => {
  const kind = str(kit.props["kind"], "text"), label = str(kit.props["label"]), lines = Math.max(1, num(kit.props["lines"]) ?? 1)
  const [value, setValue] = useDraft(kit, "value", str(kit.props["value"]))
  const problem = useCheck(kit, "value", kind, value)
  const change = (next: string): void => { setValue(next); kit.emit("change") }
  const field = Platform.OS === "web" && (kind === "date" || kind === "time") ? webInput(kind, label, value, {}, change)
    : <TextInput accessibilityLabel={label} style={[styles.input, lines > 1 && { minHeight: 20 * lines + 16 }]} value={value} onChangeText={change} onSubmitEditing={() => kit.emit("submit")}
      keyboardType={kind in KEYBOARD ? KEYBOARD[kind as keyof typeof KEYBOARD] : "default"} autoCapitalize={kind === "email" || kind === "url" ? "none" : "sentences"}
      multiline={lines > 1} placeholder={str(kit.props["placeholder"], kind === "date" ? "YYYY-MM-DD" : kind === "time" ? "HH:MM" : "")} placeholderTextColor={color.inkFaint} />
  return <View style={styles.field}><Label text={label} />{field}<Problem text={problem} hint={str(kit.props["hint"])} /></View>
}

const ChipsView = ({ kit }: Readonly<{ kit: Kit }>) => {
  const multiple = kit.props["multiple"] === true, label = str(kit.props["label"])
  const [value, setValue] = useDraft<JsonValue>(kit, "value", multiple ? list(kit.props["value"]) : str(kit.props["value"]))
  const chosen = new Set(multiple ? list(value).map(member => str(member)) : typeof value === "string" && value !== "" ? [value] : [])
  const problem = useCheck(kit, "value", "text", value)
  return <View style={styles.field}><Label text={label} />
    <Chips options={list(kit.props["options"])} chosen={chosen} resting={kit.resting} prefix={label || "choose"} onPick={picked => {
      setValue(multiple ? (chosen.has(picked) ? [...chosen].filter(member => member !== picked) : [...chosen, picked]) : picked === value ? "" : picked)
      kit.emit("change")
    }} />
    <Problem text={problem} hint={str(kit.props["hint"])} /></View>
}

const RatingView = ({ kit }: Readonly<{ kit: Kit }>) => {
  const max = Math.min(10, Math.max(1, num(kit.props["max"]) ?? 5)), label = str(kit.props["label"]), readonly = kit.props["readonly"] === true
  const [value, setValue] = useDraft(kit, "value", num(kit.props["value"]) ?? 0)
  return <View style={styles.field}><Label text={label} /><View style={styles.stars}>{Array.from({ length: max }, (_, at) =>
    <Pressable key={at} accessibilityRole="button" accessibilityLabel={`${label || "rating"} ${at + 1}`} disabled={readonly} hitSlop={4} onPress={() => { setValue(at + 1 === value ? 0 : at + 1); kit.emit("change") }}>
      <Ionicons name={at < value ? "star" : "star-outline"} size={22} color={at < value ? color.warn : color.inkFaint} /></Pressable>)}</View></View>
}

const SliderView = ({ kit }: Readonly<{ kit: Kit }>) => {
  const min = num(kit.props["min"]) ?? 0, max = num(kit.props["max"]) ?? 100, step = num(kit.props["step"]) || 1, label = str(kit.props["label"]), unit = str(kit.props["unit"])
  const [value, setValue] = useDraft(kit, "value", num(kit.props["value"]) ?? min)
  const set = (next: number): void => { setValue(Math.min(max, Math.max(min, Math.round(next / step) * step))); kit.emit("change") }
  return <View style={styles.field}><Label text={label} /><View style={styles.slider}>
    {Platform.OS === "web" ? webInput("range", label || "slider", value, { min, max, step }, text => set(Number(text)))
      : <View style={styles.stepper}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${label || "slider"} less`} style={styles.step} onPress={() => set(value - step)}><Ionicons name="remove" size={16} color={color.ink} /></Pressable>
        <View style={styles.track}><View style={[styles.trackFill, { width: `${((value - min) / (max - min)) * 100}%` }]} /></View>
        <Pressable accessibilityRole="button" accessibilityLabel={`${label || "slider"} more`} style={styles.step} onPress={() => set(value + step)}><Ionicons name="add" size={16} color={color.ink} /></Pressable>
      </View>}
    <Text style={styles.sliderValue}>{value}{unit === "" ? "" : ` ${unit}`}</Text></View></View>
}

const ToggleView = ({ kit, box }: Readonly<{ kit: Kit; box: boolean }>) => {
  const label = str(kit.props["label"])
  const [checked, setChecked] = useDraft(kit, "checked", kit.props["checked"] === true)
  const flip = (): void => { setChecked(!checked); kit.emit("change") }
  if (box) return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={label} style={styles.checkRow} onPress={flip}>
    <Ionicons name={checked ? "checkbox" : "square-outline"} size={22} color={checked ? color.accent : color.inkMuted} /><Text style={styles.text}>{label}</Text></Pressable>
  return <View style={styles.toggleRow}><Text style={styles.text}>{label}</Text><Switch accessibilityLabel={label} value={checked} onValueChange={flip} trackColor={{ true: color.accent, false: color.border }} /></View>
}

const DetailsView = ({ kit }: Readonly<{ kit: Kit }>) => {
  const [open, setOpen] = useState(kit.props["open"] === true)
  const title = str(kit.props["title"])
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={title} style={styles.detailsHead} onPress={() => setOpen(prior => !prior)}>
      <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={14} color={color.inkSecondary} /><Text style={styles.detailsTitle}>{title}</Text></Pressable>
    {open && <View style={styles.column}>{kit.children}</View>}
  </View>
}

const ButtonView = ({ kit }: Readonly<{ kit: Kit }>) => {
  const variant = str(kit.props["variant"], "primary"), icon = iconName(kit.props["icon"]), disabled = kit.props["disabled"] === true || kit.resting
  const ink = variant === "primary" || variant === "danger" ? color.onAccent : variant === "ghost" ? color.accent : color.ink
  return <Pressable accessibilityRole="button" accessibilityLabel={str(kit.props["label"])} disabled={disabled} onPress={() => kit.emit("press")}
    style={[styles.button, variant === "secondary" && styles.buttonSecondary, variant === "danger" && styles.danger, variant === "ghost" && styles.buttonGhost, disabled && styles.resting]}>
    {icon !== undefined && <Ionicons name={icon} size={14} color={ink} />}<Text style={[styles.buttonText, { color: ink }]}>{str(kit.props["label"])}</Text></Pressable>
}

const open = (href: string, kit: Kit): void => {
  const link = referenceLink(href)
  if (link !== undefined) { kit.onOpen(link); return }
  const file = /^sha256:([0-9a-f]{64})$/.exec(href)
  void Linking.openURL(file !== null ? kit.source(file[1]!) : href).catch(() => {})
}

/** The registry: one drawing per catalogue type. Tabs are drawn by the runtime, which chooses the shown tab. */
export const KIT: Readonly<Record<string, Component>> = {
  stack: kit => <View style={[styles.column, kit.props["direction"] === "horizontal" && styles.rowWrap, kit.props["wrap"] === false && { flexWrap: "nowrap" }, { gap: GAP[str(kit.props["gap"], "md") as keyof typeof GAP] ?? 8 },
    kit.props["align"] !== undefined && { alignItems: ({ start: "flex-start", center: "center", end: "flex-end", stretch: "stretch" } as const)[str(kit.props["align"])] },
    kit.props["justify"] !== undefined && { justifyContent: ({ start: "flex-start", center: "center", end: "flex-end", between: "space-between" } as const)[str(kit.props["justify"])] }]}>{kit.children}</View>,
  // Rows of equal cells, laid out explicitly: percentage bases in a wrapping row measure wrong on Android (Pixel 9,
  // 2026-09-22: the first metric of a two-column grid filled the grid's whole height and the second drew over the tabs).
  grid: kit => { const columns = Math.min(3, Math.max(1, num(kit.props["columns"]) ?? 2)), gap = GAP[str(kit.props["gap"], "md") as keyof typeof GAP] ?? 8
    const cells = Array.isArray(kit.children) ? kit.children : [kit.children]
    const rows = Array.from({ length: Math.ceil(cells.length / columns) }, (_, row) => cells.slice(row * columns, row * columns + columns))
    return <View style={{ gap }}>{rows.map((cells, row) => <View key={row} style={{ flexDirection: "row", alignItems: "stretch", gap }}>
      {Array.from({ length: columns }, (_, at) => <View key={at} style={{ flex: 1, minWidth: 0 }}>{cells[at] ?? null}</View>)}
    </View>)}</View> },
  section: kit => <View style={styles.section}>{str(kit.props["title"]) !== "" && <Text style={styles.title}>{str(kit.props["title"])}</Text>}{str(kit.props["description"]) !== "" && <Text style={styles.muted}>{str(kit.props["description"])}</Text>}{kit.children}</View>,
  divider: () => <View style={styles.divider} />,
  tabs: kit => <>{kit.children}</>,
  tab: kit => <View style={styles.column}>{kit.children}</View>,
  details: kit => <DetailsView kit={kit} />,
  heading: kit => <Text style={[styles.heading, { fontSize: ({ 1: 20, 2: 17, 3: 15 } as const)[num(kit.props["level"]) ?? 2] ?? 17 }]}>{str(kit.props["text"])}</Text>,
  text: kit => <Text style={[styles.text, kit.props["variant"] === "caption" && styles.caption, kit.props["variant"] === "muted" && styles.muted, kit.props["variant"] === "strong" && styles.strong, kit.props["align"] !== undefined && { textAlign: ({ start: "left", center: "center", end: "right" } as const)[str(kit.props["align"])] }]}>{str(kit.props["text"])}</Text>,
  note: kit => { const tone = toneOf(kit.props["tone"]); return <View style={styles.note}><Ionicons name={TONE[tone][0]} size={16} color={TONE[tone][1]} /><View style={styles.body}>{str(kit.props["title"]) !== "" && <Text style={styles.strongText}>{str(kit.props["title"])}</Text>}<Text style={styles.noteText}>{str(kit.props["text"])}</Text></View></View> },
  image: kit => { const uri = imageUri(kit.props["src"], kit.source); return uri === undefined ? <View style={[styles.imageMissing, { height: num(kit.props["height"]) ?? 160 }]}><Ionicons name="image-outline" size={24} color={color.inkFaint} /></View>
    : <Image accessibilityLabel={str(kit.props["alt"])} accessibilityIgnoresInvertColors source={{ uri }} resizeMode="cover" style={[styles.image, { height: num(kit.props["height"]) ?? 160 }, kit.props["round"] === true && { borderRadius: 999 }]} /> },
  avatar: kit => { const size = ({ sm: 32, md: 44, lg: 64 } as const)[str(kit.props["size"], "md")] ?? 44, uri = imageUri(kit.props["src"], kit.source), name = str(kit.props["name"])
    return uri !== undefined ? <Image accessibilityLabel={name} accessibilityIgnoresInvertColors source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color.panel }} />
      : <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}><Text style={[styles.avatarText, { fontSize: size * 0.4 }]}>{name.split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() ?? "").join("")}</Text></View> },
  badge: kit => { const tone = toneOf(kit.props["tone"]); return <View style={[styles.badge, { backgroundColor: color.accentSoft }]}><Text style={[styles.badgeText, tone !== "info" && { color: TONE[tone][1] }]}>{str(kit.props["text"])}</Text></View> },
  icon: kit => { const name = iconName(kit.props["name"]); return name === undefined ? null : <Ionicons name={name} size={({ sm: 14, md: 18, lg: 24 } as const)[str(kit.props["size"], "md")] ?? 18} color={kit.props["tone"] === undefined ? color.ink : TONE[toneOf(kit.props["tone"])][1]} /> },
  metric: kit => <View style={styles.stat}>
    <View style={styles.statValueRow}><Text style={styles.statValue}>{str(kit.props["value"])}</Text>{str(kit.props["unit"]) !== "" && <Text style={styles.statUnit}>{str(kit.props["unit"])}</Text>}</View>
    <Text style={styles.statLabel}>{str(kit.props["label"])}</Text>
    {str(kit.props["delta"]) !== "" && <View style={styles.statDelta}>{(kit.props["trend"] === "up" || kit.props["trend"] === "down") && <Ionicons name={kit.props["trend"] === "up" ? "arrow-up" : "arrow-down"} size={11} color={trendInk(kit.props["trend"])} />}<Text style={[styles.statDeltaText, { color: trendInk(kit.props["trend"]) }]}>{str(kit.props["delta"])}</Text></View>}
    {str(kit.props["note"]) !== "" && <Text style={styles.statNote}>{str(kit.props["note"])}</Text>}
  </View>,
  facts: kit => <View style={styles.facts}>{list(kit.props["items"]).map((fact, at) => <View key={at} style={styles.fact}><Text style={styles.factLabel}>{str(rec(fact)["label"])}</Text><Text style={styles.factValue}>{str(rec(fact)["value"])}</Text></View>)}</View>,
  table: kit => <TableView kit={kit} />,
  row: kit => { const uri = imageUri(kit.props["image"], kit.source), pressable = kit.emit !== undefined
    const body = <>
      {uri !== undefined && <Image accessibilityIgnoresInvertColors source={{ uri }} style={styles.thumb} />}
      <View style={styles.body}><Text style={styles.listTitle}>{str(kit.props["title"])}</Text>{str(kit.props["detail"]) !== "" && <Text style={styles.listDetail}>{str(kit.props["detail"])}</Text>}</View>
      <View style={styles.listSide}>{str(kit.props["meta"]) !== "" && <Text style={styles.listMeta}>{str(kit.props["meta"])}</Text>}{str(kit.props["badge"]) !== "" && <View style={styles.badge}><Text style={styles.badgeText}>{str(kit.props["badge"])}</Text></View>}</View>
    </>
    return pressable ? <Pressable accessibilityRole="button" accessibilityLabel={str(kit.props["title"])} style={styles.listRow} onPress={() => kit.emit("press")}>{body}</Pressable> : <View style={styles.listRow}>{body}</View> },
  progress: kit => { const value = Math.min(1, Math.max(0, num(kit.props["value"]) ?? 0)); return <View style={styles.field}>
    <View style={styles.progressHead}><Text style={styles.fieldLabel}>{str(kit.props["label"])}</Text><Text style={styles.progressPercent}>{Math.round(value * 100)}%</Text></View>
    <View style={styles.progressTrack} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }}><View style={[styles.trackFill, { width: `${value * 100}%` }]} /></View>
    {str(kit.props["text"]) !== "" && <Text style={styles.hint}>{str(kit.props["text"])}</Text>}</View> },
  steps: kit => <View style={styles.steps}>{list(kit.props["items"]).map((step, at) => { const held = rec(step), state = str(held["state"], "todo") as keyof typeof STEP
    return <View key={at} style={styles.stepRow}><Ionicons name={STEP[state]?.[0] ?? "ellipse-outline"} size={16} color={STEP[state]?.[1] ?? color.inkFaint} />
      <View style={styles.body}><Text style={[styles.text, state === "active" && styles.strong, state === "todo" && styles.muted]}>{str(held["label"])}</Text>{str(held["detail"]) !== "" && <Text style={styles.listDetail}>{str(held["detail"])}</Text>}</View></View> })}</View>,
  chart: kit => <ChartView kit={kit} />,
  rating: kit => <RatingView kit={kit} />,
  input: kit => <InputView kit={kit} />,
  chips: kit => <ChipsView kit={kit} />,
  switch: kit => <ToggleView kit={kit} box={false} />,
  checkbox: kit => <ToggleView kit={kit} box />,
  slider: kit => <SliderView kit={kit} />,
  button: kit => <ButtonView kit={kit} />,
  link: kit => <Pressable accessibilityRole="link" accessibilityLabel={str(kit.props["label"])} style={styles.link} onPress={() => open(str(kit.props["href"]), kit)}><Ionicons name="open-outline" size={14} color={color.accent} /><Text style={styles.linkText}>{str(kit.props["label"])}</Text></Pressable>,
}

/** The tab bar the runtime draws over the shown tab. */
export const TabBar = ({ tabs, active, resting, onPick }: Readonly<{ tabs: readonly Readonly<{ label: string; value: string }>[]; active: string; resting: boolean; onPick(value: string): void }>) =>
  <View style={styles.tabBar}>{tabs.map(tab => <Pressable key={tab.value} accessibilityRole="tab" accessibilityState={{ selected: tab.value === active }} accessibilityLabel={tab.label} disabled={resting} style={[styles.tabButton, tab.value === active && styles.tabActive]} onPress={() => onPick(tab.value)}>
    <Text style={[styles.tabText, tab.value === active && styles.tabTextActive]}>{tab.label}</Text></Pressable>)}</View>

export const cardStyles = themedStyles(() => ({
  card: { alignSelf: "stretch", minWidth: 260, backgroundColor: color.surface, borderRadius: 12, borderWidth: 1, borderColor: color.border, padding: 12, gap: 10 },
}))

const styles = themedStyles(() => ({
  column: { gap: 8 },
  rowWrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  section: { gap: 8, backgroundColor: color.panel, borderRadius: 10, padding: 10 },
  divider: { height: 1, backgroundColor: color.border, alignSelf: "stretch" },
  title: { color: color.ink, fontSize: 15, fontWeight: "700" },
  heading: { color: color.ink, fontWeight: "700" },
  text: { color: color.ink, fontSize: 14, lineHeight: 20 },
  strongText: { color: color.ink, fontSize: 14, fontWeight: "600" },
  caption: { fontSize: 12, lineHeight: 16, color: color.inkSecondary },
  muted: { color: color.inkMuted },
  strong: { fontWeight: "600" },
  hint: { color: color.inkMuted, fontSize: 12 },
  problem: { color: color.danger, fontSize: 12 },
  onAccent: { color: color.onAccent },
  resting: { opacity: 0.5 },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  optionsColumn: { flexDirection: "column", alignItems: "stretch" },
  option: { borderRadius: 9, borderWidth: 1, borderColor: color.border, backgroundColor: color.accentSoft, paddingHorizontal: 12, paddingVertical: 6 },
  optionTall: { paddingVertical: 8 },
  optionRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  optionActive: { backgroundColor: color.accent, borderColor: color.accent },
  optionText: { color: color.accent, fontSize: 13, fontWeight: "600" },
  optionDetail: { color: color.inkSecondary, fontSize: 12, marginTop: 2 },
  field: { gap: 4 },
  fieldLabel: { color: color.inkSecondary, fontSize: 12, fontWeight: "600" },
  input: { borderWidth: 1, borderColor: color.border, borderRadius: 8, backgroundColor: color.panel, color: color.ink, paddingHorizontal: 10, paddingVertical: 7, fontSize: 13 },
  stars: { flexDirection: "row", gap: 4 },
  slider: { flexDirection: "row", alignItems: "center", gap: 10 },
  sliderValue: { color: color.ink, fontSize: 13, fontWeight: "600", minWidth: 32, textAlign: "right" },
  stepper: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  step: { width: 30, height: 30, borderRadius: 15, borderWidth: 1, borderColor: color.border, alignItems: "center", justifyContent: "center", backgroundColor: color.panel },
  track: { flex: 1, height: 8, borderRadius: 4, backgroundColor: color.panel, borderWidth: 1, borderColor: color.border, overflow: "hidden" },
  progressTrack: { alignSelf: "stretch", height: 8, borderRadius: 4, backgroundColor: color.panel, borderWidth: 1, borderColor: color.border, overflow: "hidden" },
  trackFill: { height: "100%", backgroundColor: color.accent },
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  checkRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32 },
  button: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", backgroundColor: color.accent, borderRadius: 9, paddingHorizontal: 14, paddingVertical: 7 },
  buttonSecondary: { backgroundColor: color.panel, borderWidth: 1, borderColor: color.border },
  buttonGhost: { backgroundColor: "transparent" },
  danger: { backgroundColor: color.danger },
  buttonText: { fontSize: 13, fontWeight: "600" },
  link: { flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start", minHeight: 32 },
  linkText: { color: color.accent, fontSize: 14, fontWeight: "600", textDecorationLine: "underline" },
  note: { flexDirection: "row", alignItems: "flex-start", gap: 8, backgroundColor: color.panel, borderRadius: 8, padding: 10 },
  noteText: { color: color.ink, fontSize: 13, lineHeight: 18 },
  image: { width: "100%", borderRadius: 10, backgroundColor: color.panel },
  imageMissing: { width: "100%", borderRadius: 10, backgroundColor: color.panel, alignItems: "center", justifyContent: "center" },
  avatar: { backgroundColor: color.accentSoft, alignItems: "center", justifyContent: "center" },
  avatarText: { color: color.accent, fontWeight: "700" },
  facts: { gap: 4 },
  fact: { flexDirection: "row", gap: 10 },
  factLabel: { color: color.inkSecondary, fontSize: 13, minWidth: 96, maxWidth: 160 },
  factValue: { flex: 1, color: color.ink, fontSize: 13 },
  stat: { minWidth: 110, backgroundColor: color.panel, borderRadius: 10, padding: 10, gap: 2 },
  statValueRow: { flexDirection: "row", alignItems: "baseline", gap: 3 },
  statValue: { color: color.ink, fontSize: 20, fontWeight: "700" },
  statUnit: { color: color.inkSecondary, fontSize: 12, fontWeight: "600" },
  statLabel: { color: color.inkSecondary, fontSize: 12 },
  statDelta: { flexDirection: "row", alignItems: "center", gap: 2 },
  statDeltaText: { fontSize: 12, fontWeight: "600" },
  statNote: { color: color.inkMuted, fontSize: 11 },
  progressHead: { flexDirection: "row", justifyContent: "space-between" },
  progressPercent: { color: color.inkSecondary, fontSize: 12, fontWeight: "600" },
  steps: { gap: 6 },
  stepRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  detailsHead: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 32 },
  detailsTitle: { color: color.ink, fontSize: 14, fontWeight: "600" },
  listRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: color.border },
  thumb: { width: 44, height: 44, borderRadius: 8, backgroundColor: color.panel },
  listTitle: { color: color.ink, fontSize: 14, fontWeight: "600" },
  listDetail: { color: color.inkSecondary, fontSize: 12, lineHeight: 16 },
  listSide: { alignItems: "flex-end", gap: 4 },
  listMeta: { color: color.ink, fontSize: 14, fontWeight: "600" },
  badge: { backgroundColor: color.accentSoft, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, alignSelf: "flex-start" },
  badgeText: { color: color.accent, fontSize: 11, fontWeight: "600" },
  rowAction: { flexDirection: "row", alignItems: "center", gap: 4, borderWidth: 1, borderColor: color.accent, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  rowActionText: { color: color.accent, fontSize: 12, fontWeight: "600" },
  table: { alignSelf: "stretch", flexGrow: 0, flexShrink: 0 },
  tableContent: { flexGrow: 0 },
  tableHead: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: color.border },
  tableRow: { flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: color.border },
  cell: { paddingVertical: 6, paddingHorizontal: 8, justifyContent: "center" },
  headText: { color: color.inkSecondary, fontSize: 12, fontWeight: "600" },
  cellText: { color: color.ink, fontSize: 13 },
  right: { textAlign: "right" },
  tabBar: { flexDirection: "row", flexWrap: "wrap", gap: 4, borderBottomWidth: 1, borderBottomColor: color.border },
  tabButton: { paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 2, borderBottomColor: "transparent", marginBottom: -1 },
  tabActive: { borderBottomColor: color.accent },
  tabText: { color: color.inkSecondary, fontSize: 13, fontWeight: "600" },
  tabTextActive: { color: color.accent },
}))
