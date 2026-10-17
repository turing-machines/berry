import {useEffect, useRef, useState, type ReactNode} from 'react'
import {Animated, Pressable, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {Icon} from '../ui/icon.tsx'
import type {ActivityReport, ReportStatus} from '../../../../machine/ports/report.ts'
import type {ActivityEntry} from '../conversation.ts'
import type {PresentedSurface} from '../../../../machine/ui/content.ts'
import {useStyle} from '../ui/style.tsx'
import {Prose} from '../platform/prose'
import {Diff} from './diff.tsx'
import {Code} from '../platform/code'

const statusText: Record<ReportStatus, string> = {pending: 'Pending', running: 'In progress', completed: 'Completed', failed: 'Failed', unknown: 'Unknown'}

// An activity message (AG-UI's role "activity") is the one account of the work
// between a message and its reply. While the work runs it shows its steps, the
// running one pulsing, and how long it has taken; while it waits for the person
// it says so. Once the reply or the person's next message follows, it folds into
// one line that opens in place, like a thought summary. Folding hides the work,
// never what it asks the person: its questions stay in view below that line,
// an answered one as its own quiet line. Nothing scrolls inside
// it: while it is open only its latest steps stay in view, following the work,
// and the earlier ones open on request; an unfolded finished account is whole.
// A question the work asks is one of its steps. The whole account reads in one
// size, set apart by weight and tone, never by a smaller or another typeface.
// The Activity history shows an account whole: unfolded, every step in view.
const latest = 3
// One line of the account, in the style's size.
const line = (scaled: (value: number) => number) => ({fontSize: scaled(13), lineHeight: scaled(20)})
export type ActivityState = 'working' | 'waiting' | 'open' | 'done' | 'history'
export function ActivityMessage({entries, state, since, until, question}: {entries: readonly ActivityEntry[]; state: ActivityState
  since?: number | undefined; until?: number | undefined; question?: ((source: PresentedSurface) => ReactNode) | undefined}) {
  const {color, font, scaled} = useStyle(), working = state === 'working', now = useNow(working)
  const [expanded, setExpanded] = useState(false), shown = state !== 'done' || expanded
  const asked = entries.filter(entry => 'question' in entry)
  const [earlier, setEarlier] = useState(false), hidden = state === 'done' || state === 'history' || earlier ? 0 : Math.max(0, entries.length - latest)
  const end = working ? now : until
  const seconds = since !== undefined && end !== undefined ? Math.max(0, Math.round((end - since) / 1000)) : undefined
  const duration = seconds === undefined ? '' : seconds < 1 ? 'a moment' : seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`
  const heading = working ? duration ? `Working · ${duration}` : 'Working' : state === 'waiting' ? 'Waiting for you'
    : duration ? `Worked for ${duration}` : entries.length === 1 ? '1 step' : `${entries.length} steps`
  const label = <Text accessibilityLiveRegion="polite" style={{...line(scaled), color: color.muted, fontWeight: font.weight.semibold}}>{heading}</Text>
  return <View accessibilityLabel="Activity" style={{alignSelf: 'stretch', gap: scaled(8), minWidth: 0}}>
    {state === 'done' && entries.length ? <Pressable accessibilityRole="button" accessibilityLabel={heading} aria-expanded={expanded}
      accessibilityState={{expanded}} onPress={() => setExpanded(value => !value)} style={{alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: scaled(6)}}>
      {label}<Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} color={color.muted} />
    </Pressable> : <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(8)}}>
      {working && !entries.some(running) && <Pulse color={color.accent} />}{label}
    </View>}
    {shown && !!hidden && <Pressable accessibilityRole="button" onPress={() => setEarlier(true)}
      style={{alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: scaled(6), paddingLeft: scaled(19)}}>
      <Text style={{...line(scaled), color: color.muted}}>{hidden === 1 ? 'Show 1 earlier step' : `Show ${hidden} earlier steps`}</Text>
      <Icon name="chevron-down" size={12} color={color.muted} />
    </Pressable>}
    {shown && !!entries.length && <View>
      {entries.slice(hidden).map((entry, index) => <Step key={entry.id} entry={entry} current={working && hidden + index === entries.length - 1 && running(entry)}
        last={hidden + index === entries.length - 1} question={question} />)}
    </View>}
    {!shown && !!asked.length && <View>
      {asked.map((entry, index) => <Step key={entry.id} entry={entry} current={false} last={index === asked.length - 1} question={question} />)}
    </View>}
  </View>
}

// Only a step that is still under way pulses; a finished or failed one, or a
// question waiting for the person, rests.
const running = (entry: ActivityEntry) => 'text' in entry || 'report' in entry && ['pending', 'running', 'unknown'].includes(entry.report.status)

function Step({entry, current, last, question}: {entry: ActivityEntry; current: boolean; last: boolean; question?: ((source: PresentedSurface) => ReactNode) | undefined}) {
  const {color, scaled, radius} = useStyle(), report = 'report' in entry ? entry.report : undefined
  return <View style={{flexDirection: 'row', gap: scaled(10), minWidth: 0}}>
    <View style={{width: scaled(9), alignItems: 'center'}}>
      <View style={{marginTop: scaled(7)}}>{current ? <Pulse color={color.accent} />
        : <View style={{width: scaled(7), height: scaled(7), borderRadius: radius(4), backgroundColor: color.border}} />}</View>
      {!last && <View style={{flex: 1, width: scaled(1), marginTop: scaled(4), backgroundColor: color.border}} />}
    </View>
    <View style={{flex: 1, minWidth: 0, paddingBottom: scaled(last ? 0 : 10)}}>
      {'question' in entry ? question?.(entry.question) : report ? <Operation report={report} current={current} />
        : <Text selectable style={{...line(scaled), color: current ? color.ink : color.secondary}}>{'text' in entry ? entry.text : ''}</Text>}
    </View>
  </View>
}

// A reported operation is its own disclosure: a short command needs none, and
// details open in place without a second card.
function Operation({report, current}: {report: ActivityReport; current: boolean}) {
  const {color, scaled} = useStyle(), [expanded, setExpanded] = useState(false)
  const code = report.code ?? (report.title.includes('\n') || report.title.length > 160 ? {text: report.title} : undefined)
  const shortCommand = report.code && !report.code.text.includes('\n') && report.code.text.length <= 160
  const title = (shortCommand ? report.code!.text : report.title).split(/\r?\n/, 1)[0]!.slice(0, 160)
  const details = !!(code && !shortCommand || report.text || report.steps?.length || report.changes?.length || report.abbreviated)
  const lines = (code?.text || report.text)?.split('\n').length
  return <View testID="activity-report" style={{minWidth: 0, maxWidth: '100%'}}>
    <Pressable disabled={!details} accessibilityRole="button" accessibilityLabel={title + ': ' + statusText[report.status]}
      accessibilityHint="Activity reported by the agent. Details are read-only."
      aria-expanded={expanded} accessibilityState={{expanded, disabled: !details}} onPress={() => setExpanded(value => !value)}
      style={{justifyContent: 'center'}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(7), minWidth: 0}}>
        <Text selectable={!details} numberOfLines={1} ellipsizeMode="tail" style={{...line(scaled), flexShrink: 1, minWidth: 0, color: current ? color.ink : color.secondary}}>{title}</Text>
        {/* A step that did not work is part of the account, not an alarm: agents
            try, read the result and go on; the reply says how the work ended. */}
        {report.status === 'failed' && <Text numberOfLines={1} style={{...line(scaled), flexShrink: 0, color: color.muted}}>Didn't work</Text>}
        {!!report.changes?.length && <Text numberOfLines={1} style={{...line(scaled), flexShrink: 0, color: color.muted}}>{report.changes.length} {report.changes.length === 1 ? 'file' : 'files'}</Text>}
        {!!lines && lines > 1 && <Text numberOfLines={1} style={{...line(scaled), flexShrink: 0, color: color.muted}}>{lines} lines</Text>}
        {details && <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} color={color.muted} />}
      </View>
    </Pressable>
    {expanded && details && <View style={{paddingTop: scaled(6), paddingBottom: scaled(4), gap: scaled(8), minWidth: 0}}>
      {code && !shortCommand && <Code text={code.text} language={code.language ?? ''} embedded />}
      {!!report.text && <Prose text={report.text} embedded />}
      {report.steps?.map((step, index) => <Text key={index} selectable accessibilityLabel={step.text + ': ' + statusText[step.status]}
        style={{...line(scaled), color: step.status === 'failed' ? color.danger : color.secondary}}>{step.text}</Text>)}
      {report.changes?.map((change, index) => <Diff key={index} {...change} embedded />)}
      {report.abbreviated && <Text style={{...line(scaled), color: color.muted}}>Details abbreviated.</Text>}
    </View>}
  </View>
}

function Pulse({color}: {color: string}) {
  const {scaled, radius} = useStyle()
  const opacity = useRef(new Animated.Value(1)).current
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([Animated.timing(opacity, {toValue: 0.3, duration: 700, useNativeDriver: false}),
      Animated.timing(opacity, {toValue: 1, duration: 700, useNativeDriver: false})]))
    loop.start()
    return () => loop.stop()
  }, [opacity])
  return <Animated.View style={{width: scaled(7), height: scaled(7), borderRadius: radius(4), backgroundColor: color, opacity}} />
}

function useNow(running: boolean) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  return now
}
