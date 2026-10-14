import {useState} from 'react'
import {ActivityIndicator, Pressable, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {ActivityReport as Report, ReportStatus} from '../../../../machine/ports/report.ts'
import {useTheme} from '../ui/theme.tsx'
import {Prose} from '../platform/prose'
import {Diff} from './diff.tsx'
import {Code} from '../platform/code'

const statusText: Record<ReportStatus, string> = {pending: 'Pending', running: 'In progress', completed: 'Completed', failed: 'Failed', unknown: 'Unknown'}

// One quiet journal row in both the feed and Activity. Only opened details
// receive a guide; code and changes retain their shared consumers.
export function ActivityReport({report}: {report: Report}) {
  const {color} = useTheme(), [expanded, setExpanded] = useState(false)
  const title = report.title.split(/\r?\n/, 1)[0]!.slice(0, 160)
  const code = report.code ?? (title !== report.title ? {text: report.title} : undefined)
  const details = !!(code || report.text || report.steps?.length || report.changes?.length || report.abbreviated)
  return <View testID="activity-report" style={{minWidth: 0, maxWidth: '100%'}}>
    <Pressable disabled={!details} accessibilityRole="button" accessibilityLabel={title + ': ' + statusText[report.status]}
      accessibilityHint="Activity reported by the agent. Details are read-only."
      aria-expanded={expanded} accessibilityState={{expanded, disabled: !details}} onPress={() => setExpanded(value => !value)}
      style={{minHeight: 30, justifyContent: 'center', paddingVertical: 4}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0}}>
        {report.status === 'running' ? <ActivityIndicator size={12} color={color.muted} />
          : <Ionicons name={report.status === 'completed' ? 'checkmark' : report.status === 'failed' ? 'alert-circle-outline' : report.status === 'pending' ? 'time-outline' : 'ellipsis-horizontal'} size={13} color={report.status === 'failed' ? color.danger : color.muted} />}
        <Text numberOfLines={1} ellipsizeMode="tail" style={{flexShrink: 1, minWidth: 0, color: color.secondary, fontSize: 13, lineHeight: 20}}>{title}</Text>
        {report.status === 'failed' && <Text style={{color: color.danger, fontSize: 11}}>Failed</Text>}
        {!!report.changes?.length && <Text style={{color: color.muted, fontSize: 11}}>{report.changes.length} {report.changes.length === 1 ? 'file' : 'files'}</Text>}
        {details && <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={12} color={color.muted} />}
      </View>
    </Pressable>
    {expanded && <View style={{marginLeft: 6, paddingLeft: 13, paddingTop: 2, paddingBottom: 6, borderLeftWidth: 1, borderLeftColor: color.border, gap: 8, minWidth: 0}}>
      {code && <Code text={code.text} language={code.language ?? ''} title="Details" />}
      {!!report.text && <Prose text={report.text} />}
      {report.steps?.map((step, index) => <View key={index} style={{flexDirection: 'row', gap: 8, alignItems: 'flex-start', paddingVertical: 3}}>
        <Ionicons name={step.status === 'completed' ? 'checkmark' : step.status === 'failed' ? 'close-outline' : step.status === 'running' ? 'ellipse-outline' : 'remove-outline'} size={13} color={step.status === 'failed' ? color.danger : color.muted} />
        <Text selectable accessibilityLabel={step.text + ': ' + statusText[step.status]} style={{flex: 1, color: color.secondary, fontSize: 12, lineHeight: 18}}>{step.text}</Text>
      </View>)}
      {report.changes?.map((change, index) => <Diff key={index} {...change} />)}
      {report.abbreviated && <Text style={{color: color.muted, fontSize: 11}}>Details abbreviated.</Text>}
    </View>}
  </View>
}
