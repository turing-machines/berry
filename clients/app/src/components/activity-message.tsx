import {useEffect, useRef, useState} from 'react'
import {Animated, Pressable, ScrollView, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {ActivityReport, ReportStatus} from '../../../../machine/ports/report.ts'
import type {ActivityEntry} from '../conversation.ts'
import {useTheme} from '../ui/theme.tsx'
import {Prose} from '../platform/prose'
import {Diff} from './diff.tsx'
import {Code} from '../platform/code'

const statusText: Record<ReportStatus, string> = {pending: 'Pending', running: 'In progress', completed: 'Completed', failed: 'Failed', unknown: 'Unknown'}

// An activity message (AG-UI's role "activity") is the one account of the work
// between a message and its reply, in one style while it runs and after: its
// steps in order along a path, the latest one pulsing while the work goes on, and
// how long the work has taken. A long account scrolls in place, following its latest step.
export function ActivityMessage({entries, working = false, since, until}: {entries: readonly ActivityEntry[]; working?: boolean
  since?: number | undefined; until?: number | undefined}) {
  const {color} = useTheme(), scroll = useRef<ScrollView>(null), now = useNow(working)
  const end = working ? now : until
  const seconds = since !== undefined && end !== undefined ? Math.max(0, Math.round((end - since) / 1000)) : undefined
  const duration = !seconds ? '' : seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`
  const heading = working ? duration ? `Working · ${duration}` : 'Working' : duration && `Worked for ${duration}`
  return <View accessibilityLabel="Activity" style={{alignSelf: 'stretch', gap: 8, minWidth: 0}}>
    {!!heading && <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
      {working && !entries.length && <Pulse color={color.accent} />}
      <Text accessibilityLiveRegion="polite" style={{color: color.muted, fontSize: 12, fontWeight: '500'}}>{heading}</Text>
    </View>}
    {!!entries.length && <ScrollView ref={scroll} style={{maxHeight: 280}} nestedScrollEnabled
      onContentSizeChange={() => {if (working) scroll.current?.scrollToEnd({animated: false})}}>
      {entries.map((entry, index) => <Step key={entry.id} entry={entry} current={working && index === entries.length - 1} last={index === entries.length - 1} />)}
    </ScrollView>}
  </View>
}

function Step({entry, current, last}: {entry: ActivityEntry; current: boolean; last: boolean}) {
  const {color} = useTheme(), report = 'report' in entry ? entry.report : undefined
  return <View style={{flexDirection: 'row', gap: 10, minWidth: 0}}>
    <View style={{width: 9, alignItems: 'center'}}>
      <View style={{marginTop: 8}}>{current ? <Pulse color={color.accent} />
        : <View style={{width: 7, height: 7, borderRadius: 4, backgroundColor: color.border}} />}</View>
      {!last && <View style={{flex: 1, width: 1, marginTop: 4, backgroundColor: color.border}} />}
    </View>
    <View style={{flex: 1, minWidth: 0, paddingBottom: last ? 0 : 10}}>
      {report ? <Operation report={report} current={current} />
        : <Text selectable style={{color: current ? color.ink : color.secondary, fontSize: 14, lineHeight: 22}}>{'text' in entry ? entry.text : ''}</Text>}
    </View>
  </View>
}

// A reported operation is its own disclosure: a short command needs none, and
// details open in place without a second card.
function Operation({report, current}: {report: ActivityReport; current: boolean}) {
  const {color} = useTheme(), [expanded, setExpanded] = useState(false)
  const code = report.code ?? (report.title.includes('\n') || report.title.length > 160 ? {text: report.title} : undefined)
  const shortCommand = report.code && !report.code.text.includes('\n') && report.code.text.length <= 160
  const title = (shortCommand ? report.code!.text : report.title).split(/\r?\n/, 1)[0]!.slice(0, 160)
  const details = !!(code && !shortCommand || report.text || report.steps?.length || report.changes?.length || report.abbreviated)
  const lines = (code?.text || report.text)?.split('\n').length
  return <View testID="activity-report" style={{minWidth: 0, maxWidth: '100%'}}>
    <Pressable disabled={!details} accessibilityRole="button" accessibilityLabel={title + ': ' + statusText[report.status]}
      accessibilityHint="Activity reported by the agent. Details are read-only."
      aria-expanded={expanded} accessibilityState={{expanded, disabled: !details}} onPress={() => setExpanded(value => !value)}
      style={{minHeight: 22, justifyContent: 'center'}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0}}>
        <Text selectable={!details} numberOfLines={1} ellipsizeMode="tail" style={{flexShrink: 1, minWidth: 0, color: current ? color.ink : color.secondary,
          fontSize: 14, lineHeight: 22, ...(shortCommand ? {fontFamily: 'monospace', fontSize: 13} : {})}}>{title}</Text>
        {/* A step that did not work is part of the account, not an alarm: agents
            try, read the result and go on; the reply says how the work ended. */}
        {report.status === 'failed' && <Text numberOfLines={1} style={{flexShrink: 0, color: color.muted, fontSize: 11}}>Didn't work</Text>}
        {!!report.changes?.length && <Text numberOfLines={1} style={{flexShrink: 0, color: color.muted, fontSize: 11}}>{report.changes.length} {report.changes.length === 1 ? 'file' : 'files'}</Text>}
        {!!lines && lines > 1 && <Text numberOfLines={1} style={{flexShrink: 0, color: color.muted, fontSize: 11}}>{lines} lines</Text>}
        {details && <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={12} color={color.muted} />}
      </View>
    </Pressable>
    {expanded && details && <View style={{paddingTop: 6, paddingBottom: 4, gap: 8, minWidth: 0}}>
      {code && !shortCommand && <Code text={code.text} language={code.language ?? ''} embedded />}
      {!!report.text && <Prose text={report.text} embedded />}
      {report.steps?.map((step, index) => <Text key={index} selectable accessibilityLabel={step.text + ': ' + statusText[step.status]}
        style={{color: step.status === 'failed' ? color.danger : color.secondary, fontSize: 12, lineHeight: 18}}>{step.text}</Text>)}
      {report.changes?.map((change, index) => <Diff key={index} {...change} embedded />)}
      {report.abbreviated && <Text style={{color: color.muted, fontSize: 11}}>Details abbreviated.</Text>}
    </View>}
  </View>
}

function Pulse({color}: {color: string}) {
  const opacity = useRef(new Animated.Value(1)).current
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([Animated.timing(opacity, {toValue: 0.3, duration: 700, useNativeDriver: false}),
      Animated.timing(opacity, {toValue: 1, duration: 700, useNativeDriver: false})]))
    loop.start()
    return () => loop.stop()
  }, [opacity])
  return <Animated.View style={{width: 7, height: 7, borderRadius: 4, backgroundColor: color, opacity}} />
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
