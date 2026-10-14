import {useMemo, useState} from 'react'
import {Pressable, ScrollView, Text, View} from 'react-native'
import {diffLines, diffPreview} from '../rendering.ts'
import {useTheme} from '../ui/theme.tsx'
import {setStringAsync} from '../platform/clipboard.ts'

export function Diff({path, before, after, embedded = false}: {path: string; before: string | null; after: string; embedded?: boolean}) {
  const {color} = useTheme(), [expanded, setExpanded] = useState(false), [copied, setCopied] = useState('')
  const rows = useMemo(() => diffLines(before, after), [before, after]), preview = useMemo(() => diffPreview(rows), [rows])
  const added = rows.filter(row => row.kind === 'added').length, removed = rows.filter(row => row.kind === 'removed').length
  const folded = !embedded && (rows.length > 24 || preview.some(row => typeof row === 'number'))
  const shown = expanded || !folded ? rows : preview.slice(0, 20)
  return <View testID="file-diff" style={{minWidth: 0, borderWidth: embedded ? 0 : 1, borderColor: color.border, borderRadius: embedded ? 0 : 12, overflow: 'hidden', backgroundColor: embedded ? undefined : color.panel}}>
    <View style={{paddingHorizontal: 12, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, borderBottomWidth: 1, borderColor: color.border}}>
      <Text selectable style={{flex: 1, minWidth: 80, color: color.ink, fontSize: 12, fontFamily: 'monospace'}}>{path}</Text>
      {before === null && <Text style={{color: color.muted, fontSize: 11}}>New file</Text>}
      <Text accessibilityLabel={`${added} added lines`} style={{color: color.added, fontSize: 12}}>+{added}</Text>
      <Text accessibilityLabel={`${removed} removed lines`} style={{color: color.removed, fontSize: 12}}>−{removed}</Text>
      {folded && <Pressable accessibilityRole="button" accessibilityLabel={expanded ? 'Collapse diff' : `Show full diff · ${rows.length} lines`} aria-expanded={expanded} accessibilityState={{expanded}} onPress={() => setExpanded(value => !value)} style={{minHeight: 32, width: 70, alignItems: 'center', justifyContent: 'center'}}>
        <Text style={{color: color.accent, fontSize: 12}}>{expanded ? 'Collapse' : 'Expand'}</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel={`Copy updated ${path}`} onPress={() => {
        void setStringAsync(after).then(ok => setCopied(ok ? 'Copied' : 'Could not copy')).catch(() => setCopied('Could not copy'))
      }} style={{minHeight: 32, justifyContent: 'center', paddingHorizontal: 6}}><Text style={{color: color.secondary, fontSize: 12}}>{copied || 'Copy'}</Text></Pressable>
    </View>
    <ScrollView horizontal accessibilityLabel={`Diff for ${path}`} contentContainerStyle={{flexGrow: 1, paddingVertical: 6}}>
      <View style={{flexGrow: 1}}>
        {shown.map((row, index) => typeof row === 'number'
          ? <Pressable key={index} accessibilityRole="button" onPress={() => setExpanded(true)} style={{backgroundColor: color.fill, paddingVertical: 6, paddingHorizontal: 14}}>
            <Text style={{color: color.muted, fontSize: 12}}>↕ {row} unchanged {row === 1 ? 'line' : 'lines'}</Text>
          </Pressable>
          : <View key={index} style={{flexDirection: 'row', backgroundColor: row.kind === 'added' ? color.addedSoft : row.kind === 'removed' ? color.removedSoft : undefined, minHeight: 21}}>
            <Text accessible={false} style={{userSelect: 'none', width: 40, textAlign: 'right', paddingRight: 6, fontFamily: 'monospace', fontSize: 11, lineHeight: 21, color: color.muted}}>{row.old ?? ''}</Text>
            <Text accessible={false} style={{userSelect: 'none', width: 40, textAlign: 'right', paddingRight: 10, fontFamily: 'monospace', fontSize: 11, lineHeight: 21, color: color.muted}}>{row.next ?? ''}</Text>
            <Text accessibilityLabel={row.kind} style={{userSelect: 'none', width: 20, fontFamily: 'monospace', fontSize: 12, lineHeight: 21, color: row.kind === 'added' ? color.added : row.kind === 'removed' ? color.removed : color.muted}}>{row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : ' '}</Text>
            <Text selectable style={{paddingRight: 14, fontFamily: 'monospace', fontSize: 12, lineHeight: 21, color: color.ink}}>{row.text.replace(/\r?\n$/, '') || ' '}</Text>
            {!row.text.endsWith('\n') && <Text style={{fontSize: 10, lineHeight: 21, color: color.muted, paddingRight: 12}}>No newline</Text>}
          </View>)}
      </View>
    </ScrollView>
    {!added && !removed && <Text style={{padding: 12, fontSize: 12, color: color.muted}}>No changes</Text>}
  </View>
}
