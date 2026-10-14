import {useState} from 'react'
import {Pressable, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {ActivityReport as Report, ReportStatus} from '../../../../machine/ports/report.ts'
import {useTheme} from '../ui/theme.tsx'
import {Prose} from '../platform/prose'
import {Diff} from './diff.tsx'
import {Code} from '../platform/code'

const statusText: Record<ReportStatus, string> = {pending: 'Pending', running: 'In progress', completed: 'Completed', failed: 'Failed', unknown: 'Unknown'}

// Deliberately read-only: reports cannot acquire host authority by resembling
// a permission card, a live terminal or a file editor.
export function ActivityReport({report}: {report: Report}) {
  const {color} = useTheme(), [expanded, setExpanded] = useState(false)
  const title = report.title.split(/\r?\n/, 1)[0]!.slice(0, 160)
  const code = report.code ?? (title !== report.title ? {text: report.title} : undefined)
  const details = !!(code || report.text || report.steps?.length || report.changes?.length || report.abbreviated)
  return <View testID="activity-report" style={{minWidth: 0, borderWidth: 1, borderColor: color.border, borderRadius: 12, padding: 12, gap: 12, backgroundColor: color.panel}}>
    <Pressable disabled={!details} accessibilityRole="button" accessibilityLabel={title + ': ' + statusText[report.status]}
      aria-expanded={expanded} accessibilityState={{expanded, disabled: !details}} onPress={() => setExpanded(value => !value)}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
        <Ionicons name={report.status === 'completed' ? 'checkmark-circle-outline' : report.status === 'failed' ? 'alert-circle-outline' : report.status === 'running' ? 'ellipse-outline' : 'time-outline'} size={17} color={report.status === 'failed' ? color.danger : report.status === 'completed' ? color.added : color.muted} />
        <Text numberOfLines={2} ellipsizeMode="tail" style={{flex: 1, color: color.ink, fontSize: 13, fontWeight: '500'}}>{title}</Text>
        {details && <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={14} color={color.muted} />}
      </View>
      <Text style={{color: color.muted, fontSize: 11, paddingLeft: 25, marginTop: 4}}>{statusText[report.status]} · Reported by agent{report.changes?.length ? ` · ${report.changes.length} ${report.changes.length === 1 ? 'file' : 'files'}` : ''}</Text>
    </Pressable>
    {expanded && <View style={{gap: 8}}>
      {code && <Code text={code.text} language={code.language ?? ''} title="Reported operation" />}
      {!!report.text && <Prose text={report.text} />}
      {report.steps?.map((step, index) => <View key={index} style={{flexDirection: 'row', gap: 8, alignItems: 'flex-start', paddingVertical: 3}}>
        <Ionicons name={step.status === 'completed' ? 'checkmark-circle' : step.status === 'failed' ? 'close-circle-outline' : step.status === 'running' ? 'ellipse-outline' : 'ellipse-outline'} size={15} color={step.status === 'completed' ? color.added : step.status === 'failed' ? color.danger : color.muted} />
        <View style={{flex: 1, gap: 2}}><Text selectable style={{color: color.ink, fontSize: 12, lineHeight: 18}}>{step.text}</Text>
          <Text style={{color: color.muted, fontSize: 10}}>{statusText[step.status]}</Text></View>
      </View>)}
      {report.changes?.map((change, index) => <Diff key={index} {...change} />)}
      {report.abbreviated && <Text style={{color: color.muted, fontSize: 11}}>Details abbreviated.</Text>}
    </View>}
  </View>
}
