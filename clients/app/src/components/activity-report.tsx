import {useState} from 'react'
import {ActivityIndicator, Pressable, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {ActivityReport as Report, ReportStatus} from '../../../../machine/ports/report.ts'
import {useTheme} from '../ui/theme.tsx'
import {Prose} from '../platform/prose'
import {Diff} from './diff.tsx'
import {Code} from '../platform/code'

const statusText: Record<ReportStatus, string> = {pending: 'Pending', running: 'In progress', completed: 'Completed', failed: 'Failed', unknown: 'Unknown'}

// The operation itself is the disclosure. Its content has no second card or
// disclosure, and short commands need no detail view at all.
export function ActivityReport({report}: {report: Report}) {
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
      style={{minHeight: 30, justifyContent: 'center', paddingVertical: 4}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0}}>
        {report.status === 'running' ? <ActivityIndicator size={12} color={color.muted} />
          : <Ionicons name={report.status === 'completed' ? 'checkmark' : report.status === 'failed' ? 'alert-circle-outline' : report.status === 'pending' ? 'time-outline' : 'ellipsis-horizontal'} size={13} color={report.status === 'failed' ? color.danger : color.muted} />}
        <Text selectable={!details} numberOfLines={1} ellipsizeMode="tail" style={{flexShrink: 1, minWidth: 0, color: color.secondary, fontSize: 13, lineHeight: 20, ...(shortCommand ? {fontFamily: 'monospace'} : {})}}>{title}</Text>
        {report.status === 'failed' && <Text numberOfLines={1} style={{flexShrink: 0, color: color.danger, fontSize: 11}}>Failed</Text>}
        {!!report.changes?.length && <Text numberOfLines={1} style={{flexShrink: 0, color: color.muted, fontSize: 11}}>{report.changes.length} {report.changes.length === 1 ? 'file' : 'files'}</Text>}
        {!!lines && lines > 1 && <Text numberOfLines={1} style={{flexShrink: 0, color: color.muted, fontSize: 11}}>{lines} lines</Text>}
        {details && <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={12} color={color.muted} />}
      </View>
    </Pressable>
    {expanded && details && <View style={{paddingTop: 4, paddingBottom: 12, gap: 8, minWidth: 0}}>
      {code && !shortCommand && <Code text={code.text} language={code.language ?? ''} embedded />}
      {!!report.text && <Prose text={report.text} embedded />}
      {report.steps?.map((step, index) => <View key={index} style={{flexDirection: 'row', gap: 8, alignItems: 'flex-start', paddingVertical: 3}}>
        <Ionicons name={step.status === 'completed' ? 'checkmark' : step.status === 'failed' ? 'close-outline' : step.status === 'running' ? 'ellipse-outline' : 'remove-outline'} size={13} color={step.status === 'failed' ? color.danger : color.muted} />
        <Text selectable accessibilityLabel={step.text + ': ' + statusText[step.status]} style={{flex: 1, color: color.secondary, fontSize: 12, lineHeight: 18}}>{step.text}</Text>
      </View>)}
      {report.changes?.map((change, index) => <Diff key={index} {...change} embedded />)}
      {report.abbreviated && <Text style={{color: color.muted, fontSize: 11}}>Details abbreviated.</Text>}
    </View>}
  </View>
}
