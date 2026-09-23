import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Alert, Platform, View } from "react-native"

import type { WireJson as JsonValue } from "../../../server/wire.ts"
import type { Binding, CardSpec, Element } from "../../../utils/cards.ts"
import { applyAction, applyReport, bindingsOf, foldState, marksOf, repeated, resolve, setPath, shown, type Report, type Scope, type State } from "../../../utils/card-state.ts"
import { cardStyles, KIT, TabBar, type Kit } from "./card-kit.tsx"
import type { ReferenceLink } from "./screen-link.ts"

/** A card as the feed shows it: its message's Block, its specification and the reports the record holds for it.
 * The card runs one model of state, the client's draft: seeded by the spec's `state`, folded from the recorded
 * reports (utils/card-state.ts), written by the components' bound props and the local actions, read by every
 * expression. A `report` is the one act that leaves: its event and the marks it made go out through the screen
 * report door and come back as a recorded report, which the card applies once; until it comes back the marks are
 * applied on trust and the report remembered, so a recorded report that matches a pending one is not applied
 * twice. A tap sends nothing but a report; a report sends nothing while a check fails. */
export type CardFace = Readonly<{ block: string; spec: CardSpec; answers: readonly Report[] }>
type Act = (block: string, report: Report) => void
const RESTING_MS = 1500

/** Asks the person once before a binding that says so runs; a cancelled ask runs nothing. */
const confirmed = (confirm: NonNullable<Binding["confirm"]>): Promise<boolean> => {
  if (Platform.OS === "web") return Promise.resolve(globalThis.confirm(confirm.message === undefined ? confirm.title : `${confirm.title}\n\n${confirm.message}`))
  return new Promise(resolve => Alert.alert(confirm.title, confirm.message, [{ text: "Cancel", style: "cancel", onPress: () => resolve(false) }, { text: "OK", style: confirm.danger ? "destructive" : "default", onPress: () => resolve(true) }], { cancelable: true, onDismiss: () => resolve(false) }))
}

/** The machine's key store door a secret field sends its key to (`PUT /secrets/:name` {value, uses}). */
export type SealKey = (name: string, value: string, uses: readonly string[]) => Promise<void>

export const CardFaceView = ({ face, source, onOpen, onAct, onSeal }: Readonly<{ face: CardFace; source(address: string): string; onOpen(link: ReferenceLink): void; onAct?: Act; onSeal?: SealKey }>) => {
  // The state the card runs by stands in `live`, written at once by every act, so a report fired in the same tick
  // as the write it answers reads the written value; React's state mirrors it for the drawing.
  const [state, setState] = useState<State>(() => foldState(face.spec.state, face.answers))
  const live = useRef(state)
  const update = useCallback((next: (prior: State) => State): void => { live.current = next(live.current); setState(live.current) }, [])
  const folded = useRef(face.answers.length)
  const pending = useRef<string[]>([])
  const checks = useRef(new Map<string, () => string | undefined>())
  const seals = useRef(new Map<string, () => Promise<string | undefined>>())
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({})
  const [resting, setResting] = useState(false)
  // A recorded report the card already applied on trust is not applied again; any other is the record's word.
  useEffect(() => {
    for (const report of face.answers.slice(folded.current)) {
      const key = JSON.stringify(report), at = pending.current.indexOf(key)
      if (at >= 0) pending.current.splice(at, 1)
      else update(prior => applyReport(prior, report))
    }
    folded.current = face.answers.length
  }, [face.answers, update])
  useEffect(() => {
    if (!resting) return
    const timer = setTimeout(() => setResting(false), RESTING_MS)
    return () => clearTimeout(timer)
  }, [resting])

  // A keystroke into a checked input clears what the last report said of it; the next report says it again if it stands.
  const write = useCallback((path: string, value: JsonValue): void => { update(prior => setPath(prior, path, value)); setProblems(prior => path in prior ? Object.fromEntries(Object.entries(prior).filter(([held]) => held !== path)) : prior) }, [update])
  const register = useCallback((path: string, check: () => string | undefined): (() => void) => { checks.current.set(path, check); return () => { if (checks.current.get(path) === check) checks.current.delete(path) } }, [])
  const seal = useCallback((key: string, store: () => Promise<string | undefined>): (() => void) => { seals.current.set(key, store); return () => { if (seals.current.get(key) === store) seals.current.delete(key) } }, [])

  const run = useCallback(async (bindings: readonly Binding[], scope: Scope): Promise<void> => {
    for (const binding of bindings) {
      if (binding.confirm !== undefined && !(await confirmed(binding.confirm))) return
      if (binding.action !== "report") { update(prior => applyAction(prior, binding, scope)); continue }
      const found = Object.fromEntries([...checks.current].flatMap(([path, check]) => { const held = check(); return held === undefined ? [] : [[path, held]] }))
      setProblems(found)
      if (Object.keys(found).length > 0) return
      // Every key a secret field holds is stored before the report leaves, and the report leaves only if all are: the
      // snapshot then holds `{secret: NAME}` where a bound field stood, never what the person typed.
      const sealed = await Promise.all([...seals.current].map(async ([key, store]) => [key, await store()] as const))
      const unsealed = Object.fromEntries(sealed.filter((held): held is readonly [string, string] => held[1] !== undefined))
      if (Object.keys(unsealed).length > 0) { setProblems(unsealed); return }
      const snapshot = live.current
      const report: Report = { event: resolve(binding.params["event"] ?? null, snapshot, scope), set: marksOf(binding, snapshot, scope) }
      const recorded = { event: report.event, ...(report.set!.length === 0 ? {} : { set: report.set }) }
      pending.current.push(JSON.stringify(recorded))
      update(prior => applyReport(prior, recorded))
      setResting(true)
      onAct?.(face.block, recorded)
    }
  }, [face.block, onAct, update])

  const draw = (element: Element, scope: Scope, key: string): ReactNode => {
    if (!shown(element, state, scope)) return null
    const component = KIT[element.type]
    if (component === undefined) return null
    const props = resolve(element.props, state, scope) as Kit["props"]
    const bindings = bindingsOf(element.props, scope)
    const emitFor = (event: string, item: JsonValue, index: number): void => { const bound = element.on?.[event]; if (bound !== undefined) void run(bound, { item, index, basePath: scope === undefined ? "" : `${scope.basePath}/${index}` }) }
    const emit = (event: string): void => { const bound = element.on?.[event]; if (bound !== undefined) void run(bound, scope) }
    let children: ReactNode
    if (element.type === "tabs") children = <Tabs key={key} element={element} scope={scope} props={props} bindings={bindings} write={write} emit={emit} resting={resting} draw={draw} />
    else if (element.repeat !== undefined) {
      const held = repeated(element.repeat.statePath, state, scope)
      children = held === undefined ? null : held.items.flatMap((item, index) => element.children.map((child, at) => draw(child, { item, index, basePath: `${held.path}/${index}` }, `${key}.${index}.${at}`)))
    } else children = element.children.map((child, at) => draw(child, scope, `${key}.${at}`))
    const kit: Kit = { props, bindings, write: (prop, value) => { const path = bindings[prop]; if (path !== undefined) write(path, value) }, emit, emitFor, children, problems, register, seal, storeSecret: onSeal, source, onOpen, resting }
    return <Slot key={key} component={component} kit={kit} />
  }

  return <View style={cardStyles.card}>{draw(face.spec.root, undefined, "root")}</View>
}

/** A component drawn as a React element of its own, so its hooks have a home. */
const Slot = ({ component, kit }: Readonly<{ component: (kit: Kit) => ReactNode; kit: Kit }>) => <>{component(kit)}</>

/** Tabs: the bar over the tab children, the one whose value is the bound or chosen value shown. */
const Tabs = ({ element, scope, props, bindings, write, emit, resting, draw }: Readonly<{ element: Element; scope: Scope; props: Kit["props"]; bindings: Kit["bindings"]; write(path: string, value: JsonValue): void; emit(event: string): void; resting: boolean; draw(element: Element, scope: Scope, key: string): ReactNode }>) => {
  const tabs = element.children.map(child => ({ value: String(child.props["value"] ?? ""), label: String(child.props["label"] ?? child.props["value"] ?? "") }))
  const [local, setLocal] = useState(tabs[0]?.value ?? "")
  const bound = bindings["value"]
  const active = bound !== undefined && typeof props["value"] === "string" && props["value"] !== "" ? props["value"] : bound !== undefined ? tabs[0]?.value ?? "" : local
  return <View style={{ gap: 10 }}>
    <TabBar tabs={tabs} active={active} resting={resting} onPick={value => { if (bound !== undefined) write(bound, value); else setLocal(value); emit("change") }} />
    {element.children.filter(child => String(child.props["value"] ?? "") === active).map((child, at) => draw(child, scope, `tab.${active}.${at}`))}
  </View>
}
