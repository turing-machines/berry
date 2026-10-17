import {useMemo, useState} from 'react'
import {Pressable, ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {diffLines, diffPreview} from '../rendering.ts'
import {useStyle} from '../ui/style.tsx'
import {setStringAsync} from '../platform/clipboard.ts'

export function Diff({path, before, after, embedded = false}: {path: string; before: string | null; after: string; embedded?: boolean}) {
  const {color, scaled, radius, font} = useStyle(), [expanded, setExpanded] = useState(false), [copied, setCopied] = useState('')
  const rows = useMemo(() => diffLines(before, after), [before, after]), preview = useMemo(() => diffPreview(rows), [rows])
  const added = rows.filter(row => row.kind === 'added').length, removed = rows.filter(row => row.kind === 'removed').length
  const folded = !embedded && (rows.length > 24 || preview.some(row => typeof row === 'number'))
  const shown = expanded || !folded ? rows : preview.slice(0, 20)
  return <View testID="file-diff" style={{minWidth: 0, borderWidth: embedded ? 0 : 1, borderColor: color.border, borderRadius: radius(embedded ? 0 : 12), overflow: 'hidden', backgroundColor: embedded ? undefined : color.panel}}>
    <View style={{paddingHorizontal: scaled(12), paddingVertical: scaled(8), flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: scaled(8), borderBottomWidth: 1, borderColor: color.border}}>
      <Text selectable style={{flex: 1, minWidth: scaled(80), color: color.ink, fontSize: scaled(12), fontFamily: font.mono}}>{path}</Text>
      {before === null && <Text style={{color: color.muted, fontSize: scaled(11)}}>New file</Text>}
      <Text accessibilityLabel={`${added} added lines`} style={{color: color.added, fontSize: scaled(12)}}>+{added}</Text>
      <Text accessibilityLabel={`${removed} removed lines`} style={{color: color.removed, fontSize: scaled(12)}}>−{removed}</Text>
      {folded && <Pressable accessibilityRole="button" accessibilityLabel={expanded ? 'Collapse diff' : `Show full diff · ${rows.length} lines`} aria-expanded={expanded} accessibilityState={{expanded}} onPress={() => setExpanded(value => !value)} style={{minHeight: scaled(32), width: scaled(70), alignItems: 'center', justifyContent: 'center'}}>
        <Text style={{color: color.accent, fontSize: scaled(12)}}>{expanded ? 'Collapse' : 'Expand'}</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel={`Copy updated ${path}`} onPress={() => {
        void setStringAsync(after).then(ok => setCopied(ok ? 'Copied' : 'Could not copy')).catch(() => setCopied('Could not copy'))
      }} style={{minHeight: scaled(32), justifyContent: 'center', paddingHorizontal: scaled(6)}}><Text style={{color: color.secondary, fontSize: scaled(12)}}>{copied || 'Copy'}</Text></Pressable>
    </View>
    <ScrollView horizontal accessibilityLabel={`Diff for ${path}`} contentContainerStyle={{flexGrow: 1, paddingVertical: scaled(6)}}>
      <View style={{flexGrow: 1}}>
        {shown.map((row, index) => typeof row === 'number'
          ? <Pressable key={index} accessibilityRole="button" onPress={() => setExpanded(true)} style={{backgroundColor: color.fill, paddingVertical: scaled(6), paddingHorizontal: scaled(14)}}>
            <Text style={{color: color.muted, fontSize: scaled(12)}}>↕ {row} unchanged {row === 1 ? 'line' : 'lines'}</Text>
          </Pressable>
          : <View key={index} style={{flexDirection: 'row', backgroundColor: row.kind === 'added' ? color.addedSoft : row.kind === 'removed' ? color.removedSoft : undefined, minHeight: scaled(21)}}>
            <Text accessible={false} style={{userSelect: 'none', width: scaled(40), textAlign: 'right', paddingRight: scaled(6), fontFamily: font.mono, fontSize: scaled(11), lineHeight: scaled(21), color: color.muted}}>{row.old ?? ''}</Text>
            <Text accessible={false} style={{userSelect: 'none', width: scaled(40), textAlign: 'right', paddingRight: scaled(10), fontFamily: font.mono, fontSize: scaled(11), lineHeight: scaled(21), color: color.muted}}>{row.next ?? ''}</Text>
            <Text accessibilityLabel={row.kind} style={{userSelect: 'none', width: scaled(20), fontFamily: font.mono, fontSize: scaled(12), lineHeight: scaled(21), color: row.kind === 'added' ? color.added : row.kind === 'removed' ? color.removed : color.muted}}>{row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : ' '}</Text>
            <Text selectable style={{paddingRight: scaled(14), fontFamily: font.mono, fontSize: scaled(12), lineHeight: scaled(21), color: color.ink}}>{row.text.replace(/\r?\n$/, '') || ' '}</Text>
            {!row.text.endsWith('\n') && <Text style={{fontSize: scaled(10), lineHeight: scaled(21), color: color.muted, paddingRight: scaled(12)}}>No newline</Text>}
          </View>)}
      </View>
    </ScrollView>
    {!added && !removed && <Text style={{padding: scaled(12), fontSize: scaled(12), color: color.muted}}>No changes</Text>}
  </View>
}
