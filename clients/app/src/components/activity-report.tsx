import {useState} from 'react'
import {Pressable, Text, View} from 'react-native'
import type {ActivityReport as Report, ReportStatus} from '../../../../machine/ports/report.ts'
import {useTheme} from '../ui/theme.tsx'

const statusText: Record<ReportStatus, string> = {pending: 'Pending', running: 'In progress', completed: 'Completed', failed: 'Failed', unknown: 'Unknown'}

// Deliberately read-only: reports cannot acquire host authority by resembling
// a permission card, a live terminal or a file editor.
export function ActivityReport({report}: {report: Report}) {
  const {color} = useTheme(), [expanded, setExpanded] = useState(false)
  const details = !!(report.text || report.steps?.length || report.changes?.length || report.abbreviated)
  return <View testID="activity-report" style={{borderLeftWidth: 2, borderLeftColor: color.faint, paddingLeft: 12, paddingVertical: 6, gap: 6}}>
    <Pressable disabled={!details} accessibilityRole="button" accessibilityLabel={report.title + ': ' + statusText[report.status]}
      accessibilityState={{expanded, disabled: !details}} onPress={() => setExpanded(value => !value)}>
      <Text style={{color: color.secondary, fontSize: 13}}>{report.title}</Text>
      <Text style={{color: color.muted, fontSize: 11}}>{statusText[report.status]} · Reported by agent{details ? expanded ? ' · Hide details' : ' · Show details' : ''}</Text>
    </Pressable>
    {expanded && <View style={{gap: 8}}>
      {!!report.text && <Text selectable style={{color: color.secondary, fontSize: 12, lineHeight: 18}}>{report.text}</Text>}
      {report.steps?.map((step, index) => <Text key={index} selectable style={{color: color.secondary, fontSize: 12}}>{statusText[step.status]} · {step.text}</Text>)}
      {report.changes?.map((change, index) => <View key={index} style={{gap: 4}}>
        <Text selectable style={{color: color.secondary, fontSize: 12}}>{change.path}</Text>
        <Text style={{color: color.muted, fontSize: 11}}>Before</Text>
        <Text selectable style={{color: color.secondary, fontSize: 12}}>{change.before === null ? 'New file' : change.before || '(empty)'}</Text>
        <Text style={{color: color.muted, fontSize: 11}}>After</Text>
        <Text selectable style={{color: color.secondary, fontSize: 12}}>{change.after || '(empty)'}</Text>
      </View>)}
      {report.abbreviated && <Text style={{color: color.muted, fontSize: 11}}>Details abbreviated. Original events are available in Activity.</Text>}
    </View>}
  </View>
}
